// Summary statistics for a Q1 result (docs/BENCHMARK_METHODOLOGY.md, "Fresh held-out set").
// Takes: bench/results/consumers-<set><suffix>.json (argument: its file name).
// Returns: prints, and writes next to it as summary-<same name>: per-repo and pooled precision,
// recall and coverage; micro (pooled counts) and macro (mean of per-repo values) averages; and
// 95% bootstrap intervals that resample whole commits. Deterministic: the generator is seeded.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const name = process.argv[2];
const result = JSON.parse(readFileSync(posix.join(HERE, 'results', name), 'utf8'));
const RESAMPLES = 2000;

/** Counts of one commit: findings with an oracle error are left out, as in consumers.mjs. */
function countsOf(commit) {
  const c = { tp: 0, fp: 0, fn: 0, unjudged: 0 };
  for (const s of commit.scored) {
    if (s.error !== undefined) continue;
    c.tp += s.tp.length; c.fp += s.fp.length; c.fn += s.fn.length; c.unjudged += s.unresolvable.length;
  }
  return c;
}
const add = (a, b) => ({ tp: a.tp + b.tp, fp: a.fp + b.fp, fn: a.fn + b.fn, unjudged: a.unjudged + b.unjudged });
const zero = { tp: 0, fp: 0, fn: 0, unjudged: 0 };
const ratio = (x, y) => (y === 0 ? null : x / y);
function rates(c) {
  return {
    precision: ratio(c.tp, c.tp + c.fp),
    recall: ratio(c.tp, c.tp + c.fn),
    coverage: ratio(c.tp + c.fp, c.tp + c.fp + c.unjudged),
    // F1: the harmonic mean of precision and recall, 2TP / (2TP + FP + FN). Added 2026-12-09 for heldout3.
    f1: ratio(2 * c.tp, 2 * c.tp + c.fp + c.fn),
  };
}
const mean = (xs) => { const v = xs.filter((x) => x !== null); return v.length === 0 ? null : v.reduce((a, b) => a + b, 0) / v.length; };

// mulberry32: a small seeded generator, so the intervals are the same on every run.
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function interval(values) {
  const v = values.filter((x) => x !== null).sort((a, b) => a - b);
  if (v.length === 0) return null;
  return [v[Math.floor(0.025 * (v.length - 1))], v[Math.ceil(0.975 * (v.length - 1))]];
}

const repos = result.repos.map((r) => ({ name: r.name, commits: r.commits.map(countsOf) }));
const perRepo = repos.map((r) => ({ name: r.name, commits: r.commits.length, ...r.commits.reduce(add, zero), ...rates(r.commits.reduce(add, zero)) }));
const pooled = repos.flatMap((r) => r.commits).reduce(add, zero);

// Bootstrap: resample commits within each repo (repos are fixed, as the set's design is), recompute.
const random = rng(1);
const samples = { microP: [], microR: [], microF1: [], macroP: [], macroR: [] };
for (let i = 0; i < RESAMPLES; i++) {
  const repoTotals = repos.map((r) => {
    let t = zero;
    for (let k = 0; k < r.commits.length; k++) t = add(t, r.commits[Math.floor(random() * r.commits.length)]);
    return t;
  });
  const all = repoTotals.reduce(add, zero);
  samples.microP.push(rates(all).precision);
  samples.microR.push(rates(all).recall);
  samples.microF1.push(rates(all).f1);
  samples.macroP.push(mean(repoTotals.map((t) => rates(t).precision)));
  samples.macroR.push(mean(repoTotals.map((t) => rates(t).recall)));
}

const summary = {
  source: name,
  oracleTier: result.oracleTier ?? 'strict',
  cli: result.cli,
  perRepo,
  micro: { ...pooled, ...rates(pooled), precisionCI: interval(samples.microP), recallCI: interval(samples.microR), f1CI: interval(samples.microF1) },
  macro: {
    precision: mean(perRepo.map((r) => r.precision)),
    recall: mean(perRepo.map((r) => r.recall)),
    precisionCI: interval(samples.macroP),
    recallCI: interval(samples.macroR),
  },
  bounds: {
    allUnjudgedWrong: ratio(pooled.tp, pooled.tp + pooled.fp + pooled.unjudged),
    allUnjudgedRight: ratio(pooled.tp + pooled.unjudged, pooled.tp + pooled.fp + pooled.unjudged),
  },
  resamples: RESAMPLES,
};
writeFileSync(posix.join(HERE, 'results', `summary-${name}`), JSON.stringify(summary, null, 2) + '\n');
const f = (x) => (x === null ? '—' : x.toFixed(3));
const ci = (c) => (c === null ? '' : ` [${f(c[0])}, ${f(c[1])}]`);
for (const r of perRepo) console.log(`${r.name}: P ${f(r.precision)} R ${f(r.recall)} coverage ${f(r.coverage)} (tp ${r.tp} fp ${r.fp} fn ${r.fn} unjudged ${r.unjudged}, ${r.commits} commits)`);
console.log(`micro: P ${f(summary.micro.precision)}${ci(summary.micro.precisionCI)} R ${f(summary.micro.recall)}${ci(summary.micro.recallCI)} F1 ${f(summary.micro.f1)}${ci(summary.micro.f1CI)} coverage ${f(summary.micro.coverage)}`);
console.log(`macro: P ${f(summary.macro.precision)}${ci(summary.macro.precisionCI)} R ${f(summary.macro.recall)}${ci(summary.macro.recallCI)}`);
console.log(`precision if every unjudged claim were wrong / right: ${f(summary.bounds.allUnjudgedWrong)} / ${f(summary.bounds.allUnjudgedRight)}`);
