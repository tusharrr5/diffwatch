// Phase 4: an explainable review-risk heuristic (decision #76). Takes: a finished Report, the repo,
// and git history BEFORE the base commit (no later information). Returns: a level, the points
// behind it, and one line of evidence per signal. Not a probability, and never "safe":
// an incomplete analysis is 'unknown', and blind spots keep it from being 'low'.
import { runGit } from '../git/git.js';
import type { Report } from '../types.js';

export type RiskLevel = 'low' | 'medium' | 'high' | 'unknown';

export type RiskFactor = {
  signal: 'size' | 'spread' | 'reach' | 'untested' | 'fix-history' | 'churn';
  points: number;
  evidence: string;
};

export type RiskAssessment = {
  level: RiskLevel;
  points: number;
  factors: RiskFactor[];
  /** Why the level is not lower than its points say (blind spots, global impact, an incomplete run). */
  floors: string[];
  /** Contract breaks are reported as findings, next to the score but not inside it. */
  contractBreaks: { breaking: number; possiblyBreaking: number };
  /** History looked at: commits before the base commit. */
  window: number;
};

/** Bands and points, fixed before the evaluation on repository history (docs/BENCHMARK_METHODOLOGY.md, Q6). */
export const BANDS = { medium: 3, high: 6 } as const;
export const HISTORY_WINDOW = 300;
const FIX = /\b(fix(e[sd])?|bug|hotfix|revert|regression)\b/i;

const step = (value: number, thresholds: number[]) => thresholds.filter((t) => value >= t).length;

export type ChangeStats = { linesChanged: number; sourceFiles: string[] };
export type FileHistory = { commits: number; fixCommits: number };

/** Lines added plus deleted in changed source files, from `git diff --numstat --text` (a NUL byte can't zero a file's size). */
export function changeStats(repo: string, report: Report): ChangeStats {
  const out = runGit(repo, ['diff', '--numstat', '--text', '--no-ext-diff', '--no-textconv', '--no-renames', '-z', report.base.sha, report.head.sha]);
  let lines = 0;
  const sourceFiles: string[] = [];
  for (const record of out.split('\0').filter(Boolean)) {
    const [added, deleted, path] = record.split('\t') as [string, string, string];
    if (path === undefined || !/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(path) || path.endsWith('.d.ts') || /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\./.test(path)) continue;
    sourceFiles.push(path);
    lines += (Number(added) || 0) + (Number(deleted) || 0);
  }
  return { linesChanged: lines, sourceFiles: sourceFiles.sort() };
}

/** For each file: commits touching it among the last `window` before base, and how many look like fixes. */
export function fileHistory(repo: string, baseSha: string, files: string[], window = HISTORY_WINDOW): Map<string, FileHistory> {
  const history = new Map(files.map((file) => [file, { commits: 0, fixCommits: 0 }]));
  if (files.length === 0) return history;
  // %x01 starts a commit; the subject, then the files it touched. Only commits up to base: no future data.
  const out = runGit(repo, ['log', `-n${window}`, '--no-renames', '--format=%x01%s', '--name-only', baseSha, '--', ...files]);
  for (const block of out.split('\x01').filter(Boolean)) {
    const [subject = '', ...paths] = block.split('\n');
    const isFix = FIX.test(subject);
    for (const path of new Set(paths.filter(Boolean))) {
      const entry = history.get(path);
      if (entry === undefined) continue;
      entry.commits++;
      if (isFix) entry.fixCommits++;
    }
  }
  return history;
}

/** Pure: everything it needs is passed in, so the rules are unit-tested directly. */
export function scoreRisk(report: Report, stats: ChangeStats, history: Map<string, FileHistory>, window = HISTORY_WINDOW): RiskAssessment {
  const factors: RiskFactor[] = [];
  const add = (signal: RiskFactor['signal'], points: number, evidence: string) => {
    if (points > 0) factors.push({ signal, points, evidence });
  };

  add('size', step(stats.linesChanged, [50, 200, 500]), `${stats.linesChanged} lines added or deleted in source files`);
  add('spread', step(stats.sourceFiles.length, [3, 6, 16]), `${stats.sourceFiles.length} source files changed`);

  const confirmed = new Set<string>();
  const uncertain = new Set<string>();
  for (const finding of report.findings) {
    for (const consumer of finding.consumers) (consumer.usage === undefined ? confirmed : uncertain).add(consumer.file);
  }
  for (const file of confirmed) uncertain.delete(file);
  const reachText = `${confirmed.size} files confirmed to use a changed export${uncertain.size > 0 ? ` (and ${uncertain.size} that may)` : ''}`;
  add('reach', step(confirmed.size, [1, 6, 21]), reachText);

  const untested = report.findings.filter((f) => f.severity !== 'non-breaking' && f.consumers.length > 0 && f.tests.length === 0);
  add('untested', untested.length > 0 ? 2 : 0, `${untested.length} changed export(s) with affected files but no test reaching them: ${untested.slice(0, 3).map((f) => f.id).join(', ')}`);

  // Fix share, not a count: a busy file collects fix commits just by being busy. At least 5 commits
  // are needed before a share means anything.
  const commits = [...history.values()].reduce((sum, h) => sum + h.commits, 0);
  const fixTotal = [...history.values()].reduce((sum, h) => sum + h.fixCommits, 0);
  const share = commits >= 5 ? fixTotal / commits : 0;
  const top = [...history].filter(([, h]) => h.fixCommits > 0).sort((a, b) => b[1].fixCommits - a[1].fixCommits).slice(0, 3);
  add('fix-history', share >= 0.4 ? 2 : share >= 0.25 ? 1 : 0, `${fixTotal} of ${commits} earlier commits touching these files look like fixes (${Math.round(share * 100)}%; ${top.map(([f, h]) => `${f}: ${h.fixCommits}`).join(', ')})`);
  const busiest = Math.max(0, ...[...history.values()].map((h) => h.commits));
  add('churn', busiest >= 30 ? 1 : 0, `a changed file was touched by ${busiest} of the last ${window} commits`);

  const points = factors.reduce((sum, f) => sum + f.points, 0);
  let level: RiskLevel = points >= BANDS.high ? 'high' : points >= BANDS.medium ? 'medium' : 'low';
  const floors: string[] = [];
  if (report.incomplete !== undefined) {
    level = 'unknown';
    floors.push('the analysis is incomplete (a resource limit was hit), so the risk is unknown');
  } else if (level === 'low' && (report.untraced.length > 0 || report.globalImpact.length > 0 || uncertain.size > 0)) {
    level = 'medium';
    if (report.globalImpact.length > 0) floors.push(`global impact: ${report.globalImpact.map((g) => g.file).join(', ')}`);
    if (report.untraced.length > 0) floors.push(`${report.untraced.length} blind spot(s) DiffWatch can't trace`);
    if (uncertain.size > 0) floors.push(`${uncertain.size} file(s) may use a changed export, unconfirmed`);
  }
  return {
    level,
    points,
    factors,
    floors,
    contractBreaks: { breaking: report.summary.breaking, possiblyBreaking: report.summary.possiblyBreaking },
    window,
  };
}

export function assessRisk(repo: string, report: Report): RiskAssessment {
  const stats = changeStats(repo, report);
  return scoreRisk(report, stats, fileHistory(repo, report.base.sha, stats.sourceFiles));
}

/** The text section. The words matter: a level is "lower review risk by these signals", never "safe". */
export function formatRisk(risk: RiskAssessment): string {
  const lines = [`## Review risk (heuristic): ${risk.level.toUpperCase()}${risk.level === 'unknown' ? '' : ` (${risk.points} points)`}`, ''];
  lines.push('A weighted count of signals, not a probability. Contract breaks are the findings above; they are not part of this score.', '');
  if (risk.factors.length === 0) lines.push('- no signal scored points');
  for (const factor of risk.factors) lines.push(`- +${factor.points} ${factor.signal}: ${factor.evidence}`);
  for (const floor of risk.floors) lines.push(`- not lower because: ${floor}`);
  if (risk.level === 'low') lines.push('', 'Low means these signals are quiet, not that the change is safe.');
  return lines.join('\n');
}
