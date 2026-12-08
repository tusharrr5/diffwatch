// Tests for resource limits (audit finding A13, decision #61): when a limit is hit, the report
// says so, names the limit and what may be missing, and never reads as "nothing breaks".
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { analyze } from '../src/analyze.js';
import { analyzeIsolated } from '../src/isolated.js';
import { checkRunRequest, conclusionFor, keepGate } from '../src/action/publish.js';
import { formatJson } from '../src/report/json.js';
import { formatText } from '../src/report/text.js';
import { loadSnapshot } from '../src/repo/snapshot.js';
import { resolveCommit } from '../src/git/readAtRef.js';

const repo = inject('fixtureRepo');
/** The worker runs built JS: global-setup.ts builds dist/ before the tests. */
const workerPath = resolve(import.meta.dirname, '../dist/analyzeWorker.js');
const cli = resolve(import.meta.dirname, '../dist/cli.js');

describe('limits checked before parsing', () => {
  it('a file over the size limit is not parsed, and the snapshot lists it', () => {
    const snapshot = loadSnapshot(repo, resolveCommit(repo, 'return-type'), { maxFileBytes: 200 });
    expect(snapshot.skipped.map((file) => file.path)).toContain('src/lib/math.ts');
    expect(snapshot.codeFiles).not.toContain('src/lib/math.ts');
    expect(snapshot.skipped.every((file) => file.bytes > 200)).toBe(true);
  });

  it('a changed file over the limit is reported as not analyzed: no finding is invented or dropped silently', () => {
    const report = analyze({ repo, base: 'base', head: 'return-type', limits: { maxFileBytes: 200 } });
    // Without the limit this change is a breaking finding; with it, nothing may be concluded about it.
    expect(report.findings).toEqual([]);
    const hit = report.incomplete?.find((entry) => entry.limit === 'file-size');
    expect(hit?.files).toContain('src/lib/math.ts');
    expect(hit?.effect).toMatch(/not analyzed/);
    const text = formatText(report);
    expect(text).toContain('## INCOMPLETE ANALYSIS');
    expect(text).not.toContain('No exported contract changed.');
    expect(text.split('\n')[2]).toMatch(/INCOMPLETE/);
  });

  it('a skipped file that is NOT changed keeps the findings but still marks the report incomplete', () => {
    // interface-field changes src/lib/format.ts; at 700 bytes only src/lib/math.ts (730) is skipped.
    const full = analyze({ repo, base: 'base', head: 'interface-field' });
    const limited = analyze({ repo, base: 'base', head: 'interface-field', limits: { maxFileBytes: 700 } });
    expect(limited.findings.map((f) => f.id)).toEqual(full.findings.map((f) => f.id));
    const hit = limited.incomplete?.find((entry) => entry.limit === 'file-size');
    expect(hit?.files).toEqual(['src/lib/math.ts']);
    expect(hit?.effect).toMatch(/only through these files may be missing/);
  });

  it('too many files: the analysis stops, says why, and concludes nothing', () => {
    const report = analyze({ repo, base: 'base', head: 'return-type', limits: { maxFiles: 3 } });
    expect(report.findings).toEqual([]);
    expect(report.incomplete).toEqual([
      expect.objectContaining({ limit: 'file-count', effect: expect.stringMatching(/no export was analyzed/) }),
    ]);
    expect(report.summary.filesChanged).toBe(1);
  });

  it('too much code in one snapshot: same', () => {
    const report = analyze({ repo, base: 'base', head: 'return-type', limits: { maxSnapshotBytes: 1000 } });
    expect(report.incomplete?.[0]?.limit).toBe('snapshot-size');
    expect(report.findings).toEqual([]);
  });

  it('no limit hit: the report has no incomplete field, so every expected report is unchanged', () => {
    expect(analyze({ repo, base: 'base', head: 'return-type' }).incomplete).toBeUndefined();
  });
});

describe('time and memory, enforced from outside the analysis (worker thread)', () => {
  it('gives the same report as analyze() when no limit is hit', async () => {
    const isolated = await analyzeIsolated({ repo, base: 'base', head: 'callers-updated' }, { workerPath });
    expect(formatJson(isolated)).toBe(formatJson(analyze({ repo, base: 'base', head: 'callers-updated' })));
  });

  it('stops at the time limit and reports it, with no findings', async () => {
    const report = await analyzeIsolated({ repo, base: 'base', head: 'return-type', limits: { timeoutMs: 1 } }, { workerPath });
    expect(report.findings).toEqual([]);
    expect(report.incomplete?.[0]).toMatchObject({ limit: 'timeout' });
    expect(report.head.sha).toBe(resolveCommit(repo, 'return-type'));
    expect(report.summary.filesChanged).toBe(1);
  });

  it('stops at the memory limit and reports it', async () => {
    const report = await analyzeIsolated({ repo, base: 'base', head: 'return-type', limits: { maxMemoryMb: 16 } }, { workerPath });
    expect(report.incomplete?.[0]).toMatchObject({ limit: 'memory' });
    expect(report.findings).toEqual([]);
  });

  it('a real error is not disguised as a limit', async () => {
    await expect(analyzeIsolated({ repo, base: 'base', head: 'no-such-ref' }, { workerPath })).rejects.toThrow(/unknown ref/);
  });
});

describe('an incomplete report never looks safe', () => {
  const incomplete = () => analyze({ repo, base: 'base', head: 'return-type', limits: { maxFiles: 3 } });

  it('Check Run: neutral, not success, and the title says incomplete; failure under fail-on-breaking', () => {
    const report = incomplete();
    expect(conclusionFor(report, false)).toBe('neutral');
    expect(conclusionFor(report, true)).toBe('failure');
    expect(checkRunRequest(report, formatText(report), 'abc', false).output.title).toMatch(/^Incomplete analysis/);
    expect(keepGate(report, true, { checkRun: false, comment: 'skipped', warnings: [] })).toBe(true);
  });

  it('CLI: exit code 3, distinct from 0 (complete) and 2 (error)', () => {
    let status = 0;
    try {
      execFileSync('node', [cli, 'analyze', '--repo', repo, '--base', 'base', '--head', 'return-type', '--max-file-size', '0.1'], { stdio: 'pipe' });
    } catch (error) {
      status = (error as { status: number }).status;
    }
    expect(status).toBe(3);
  });
});
