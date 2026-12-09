// Unit tests for risk/assess.ts (decision #76): each signal's points, the floors that keep blind
// spots and incomplete analyses from reading as low risk, and the wording that never says "safe".
import { describe, expect, inject, it } from 'vitest';
import { analyze } from '../src/analyze.js';
import { assessRisk, formatRisk, scoreRisk, type FileHistory } from '../src/risk/assess.js';
import type { Finding, Report } from '../src/types.js';

const empty: Report = {
  schemaVersion: 1,
  base: { ref: 'a', sha: 'a'.repeat(40) },
  head: { ref: 'b', sha: 'b'.repeat(40) },
  findings: [],
  globalImpact: [],
  untraced: [],
  summary: { breaking: 0, possiblyBreaking: 0, nonBreaking: 0, filesChanged: 1 },
} as unknown as Report;
const quiet = { linesChanged: 10, sourceFiles: ['src/a.ts'] };
const noHistory = new Map<string, FileHistory>();
const finding = (over: Partial<Finding>): Finding => ({ id: 'src/a.ts#x', severity: 'breaking', consumers: [], tests: [], ...over }) as Finding;

describe('scoreRisk', () => {
  it('a small, isolated change with no history is low, and says low is not safe', () => {
    const risk = scoreRisk(empty, quiet, noHistory);
    expect(risk).toMatchObject({ level: 'low', points: 0, factors: [], floors: [] });
    expect(formatRisk(risk)).toContain('not that the change is safe');
    expect(formatRisk(risk)).toContain('not a probability');
  });

  it('size and spread step up at fixed thresholds', () => {
    const big = scoreRisk(empty, { linesChanged: 500, sourceFiles: Array.from({ length: 16 }, (_, i) => `s${i}.ts`) }, noHistory);
    expect(big.factors.map((f) => [f.signal, f.points])).toEqual([['size', 3], ['spread', 3]]);
    expect(big.level).toBe('high');
    expect(scoreRisk(empty, { linesChanged: 49, sourceFiles: ['a', 'b'] }, noHistory).points).toBe(0);
  });

  it('reach counts confirmed users only; unconfirmed ones keep it from being low', () => {
    const report = { ...empty, findings: [finding({ consumers: [{ file: 'u.ts', usage: 'whole-module' }] as Finding['consumers'], tests: [{ file: 't.ts' }] as Finding['tests'] })] };
    const risk = scoreRisk(report, quiet, noHistory);
    expect(risk.factors).toEqual([]);
    expect(risk.level).toBe('medium');
    expect(risk.floors[0]).toMatch(/may use a changed export/);
  });

  it('a breaking export with users but no test reaching it scores "untested"', () => {
    const report = { ...empty, findings: [finding({ consumers: [{ file: 'u.ts' }] as Finding['consumers'] })] };
    expect(scoreRisk(report, quiet, noHistory).factors.map((f) => [f.signal, f.points])).toEqual([['reach', 1], ['untested', 2]]);
  });

  it('fix history is a share, so a busy file is not penalized for being busy', () => {
    const busy = new Map([['src/a.ts', { commits: 100, fixCommits: 10 }]]);
    const fragile = new Map([['src/a.ts', { commits: 10, fixCommits: 5 }]]);
    expect(scoreRisk(empty, quiet, busy).factors.map((f) => f.signal)).toEqual(['churn']);
    expect(scoreRisk(empty, quiet, fragile).factors.map((f) => [f.signal, f.points])).toEqual([['fix-history', 2]]);
    expect(scoreRisk(empty, quiet, new Map([['src/a.ts', { commits: 2, fixCommits: 2 }]])).factors).toEqual([]); // too few commits
  });

  it('an incomplete analysis is unknown, never low', () => {
    const risk = scoreRisk({ ...empty, incomplete: [{ limit: 'timeout', detail: 'd', effect: 'e' }] }, quiet, noHistory);
    expect(risk.level).toBe('unknown');
    expect(formatRisk(risk)).toContain('UNKNOWN');
  });

  it('blind spots and global impact keep it from being low', () => {
    expect(scoreRisk({ ...empty, untraced: [{ file: 'a.css', reason: 'r' }] }, quiet, noHistory).level).toBe('medium');
    expect(scoreRisk({ ...empty, globalImpact: [{ file: 'package.json', reason: 'r' }] }, quiet, noHistory).level).toBe('medium');
  });

  it('contract breaks are reported next to the score, not inside it', () => {
    const risk = scoreRisk({ ...empty, summary: { ...empty.summary, breaking: 4 } }, quiet, noHistory);
    expect(risk.points).toBe(0);
    expect(risk.contractBreaks).toEqual({ breaking: 4, possiblyBreaking: 0 });
  });
});

describe('assessRisk on the fixture repo', () => {
  const repo = inject('fixtureRepo');
  it('reads history only up to the base commit, and is deterministic', () => {
    const report = analyze({ repo, base: 'base', head: 'return-type' });
    const first = assessRisk(repo, report);
    expect(assessRisk(repo, report)).toEqual(first);
    expect(first.level).not.toBe('unknown');
    expect(first.contractBreaks.breaking).toBe(report.summary.breaking);
  });
});
