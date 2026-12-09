// Q6: does the review-risk heuristic (decision #76) rank changes that were later fixed above those
// that were not? Takes: repo names under bench/repos. Writes: bench/results/risk-q6.json.
// Registered before any run in docs/BENCHMARK_METHODOLOGY.md (Q6). Reads git only; runs no repo code.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CLI = process.env.DIFFWATCH_CLI ?? resolve('dist/cli.js');
const REPOS = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ['zod', 'hono'];
const BEFORE = '2026-06-01';
const PER_REPO = 200;
const FUTURE_DAYS = 60;
const FIX = /\b(fix(e[sd])?|bug|hotfix|revert|regression)\b/i;
const SOURCE = (p) => /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(p) && !p.endsWith('.d.ts') && !/(^|\/)(test|tests|__tests__)\/|\.(test|spec)\./.test(p);

const git = (repo, args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 2 ** 28 });

/** First-parent commits after `since` with their date, subject and changed source files. */
function laterCommits(repo, since) {
  const out = git(repo, ['log', '--first-parent', '--no-merges', '--no-renames', '--reverse', `--since=${since}`, '--format=%x01%H%x02%ct%x02%s', '--name-only']);
  return out.split('\x01').filter(Boolean).map((block) => {
    const [head, ...paths] = block.split('\n');
    const [sha, time, subject] = head.split('\x02');
    return { sha, time: Number(time), subject, files: paths.filter(Boolean) };
  });
}

// AUC by the rank-sum formula; ties count half. Deterministic.
function auc(rows, score) {
  const pos = rows.filter((r) => r.fixedLater);
  const neg = rows.filter((r) => !r.fixedLater);
  if (pos.length === 0 || neg.length === 0) return null;
  let wins = 0;
  for (const p of pos) for (const n of neg) wins += score(p) > score(n) ? 1 : score(p) === score(n) ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function ci(rows, stat) {
  const random = rng(1);
  const values = [];
  for (let i = 0; i < 2000; i++) {
    const sample = rows.map(() => rows[Math.floor(random() * rows.length)]);
    const v = stat(sample);
    if (v !== null) values.push(v);
  }
  values.sort((a, b) => a - b);
  return [values[Math.floor(values.length * 0.025)], values[Math.ceil(values.length * 0.975) - 1]];
}

const rows = [];
for (const name of REPOS) {
  const repo = resolve('bench/repos', name);
  const commits = git(repo, ['log', '--first-parent', '--no-merges', `--before=${BEFORE}`, '--format=%H', `-n${PER_REPO}`]).trim().split('\n');
  const oldest = git(repo, ['log', '-1', '--format=%cI', commits.at(-1)]).trim();
  const future = laterCommits(repo, oldest);
  for (const sha of commits) {
    const time = Number(git(repo, ['log', '-1', '--format=%ct', sha]).trim());
    const files = git(repo, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--no-renames', `${sha}^`, sha]).split('\n').filter(SOURCE);
    if (files.length === 0) continue; // no source change: nothing to score
    const fileSet = new Set(files);
    const fixer = future.find((c) => c.time > time && c.time <= time + FUTURE_DAYS * 86400 && c.sha !== sha && FIX.test(c.subject) && c.files.some((f) => fileSet.has(f)));
    let report;
    try {
      report = JSON.parse(execFileSync('node', [CLI, 'analyze', '--repo', repo, '--base', `${sha}^`, '--head', sha, '--json', '--risk'], { encoding: 'utf8', maxBuffer: 2 ** 28, stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch (error) {
      report = error.stdout ? JSON.parse(error.stdout) : undefined; // exit code 3: incomplete, still a report
    }
    if (report?.risk === undefined) { rows.push({ repo: name, sha, error: true }); continue; }
    const pointsOf = (signal) => report.risk.factors.find((f) => f.signal === signal)?.points ?? 0;
    rows.push({
      repo: name, sha, level: report.risk.level, points: report.risk.points,
      withoutFixHistory: report.risk.points - pointsOf('fix-history') - pointsOf('churn'),
      lines: Number(/(\d+) lines/.exec(report.risk.factors.find((f) => f.signal === 'size')?.evidence ?? '')?.[1] ?? 0),
      fixedLater: fixer !== undefined, fixer: fixer?.sha,
    });
    process.stderr.write(`${name} ${sha.slice(0, 7)} ${report.risk.level} ${report.risk.points} ${fixer ? 'fixed' : ''}\n`);
  }
}

const scored = rows.filter((r) => !r.error);
// lines is 0 below 50 (no size factor): recompute it from git for the size-only baseline.
for (const r of scored) {
  const numstat = git(resolve('bench/repos', r.repo), ['diff', '--numstat', '--no-renames', `${r.sha}^`, r.sha]);
  r.lines = numstat.split('\n').filter(Boolean).map((l) => l.split('\t')).filter(([, , p]) => SOURCE(p)).reduce((s, [a, d]) => s + (Number(a) || 0) + (Number(d) || 0), 0);
}
const byLevel = {};
for (const level of ['low', 'medium', 'high', 'unknown']) {
  const group = scored.filter((r) => r.level === level);
  byLevel[level] = { n: group.length, fixedLater: group.filter((r) => r.fixedLater).length, rate: group.length ? group.filter((r) => r.fixedLater).length / group.length : null };
}
const measures = {
  points: (s) => auc(s, (r) => r.points),
  withoutHistory: (s) => auc(s, (r) => r.withoutFixHistory),
  linesOnly: (s) => auc(s, (r) => r.lines),
  pointsMinusLines: (s) => { const a = auc(s, (r) => r.points), b = auc(s, (r) => r.lines); return a === null || b === null ? null : a - b; },
};
const result = {
  cli: CLI, repos: REPOS, before: BEFORE, perRepo: PER_REPO, futureDays: FUTURE_DAYS,
  scored: scored.length, errors: rows.length - scored.length, baseRate: scored.filter((r) => r.fixedLater).length / scored.length,
  byLevel,
  auc: Object.fromEntries(Object.entries(measures).map(([k, f]) => [k, { value: f(scored), ci: ci(scored, f) }])),
  rows,
};
writeFileSync('bench/results/risk-q6.json', `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ ...result, rows: undefined }, null, 2));
