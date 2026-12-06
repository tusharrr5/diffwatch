// Checks the expected-report files themselves (the spec), before any analyzer exists:
// every fixture tag has one, the SHAs match the built fixture, and every list follows
// the sort order documented in src/types.ts. Catches typos in hand-written JSON early.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import type { Report } from '../src/types.js';

const EXPECTED_DIR = resolve(import.meta.dirname, '../fixtures/expected');
const files = readdirSync(EXPECTED_DIR).filter((f) => f.endsWith('.json')).sort();

const load = (file: string): Report =>
  JSON.parse(readFileSync(resolve(EXPECTED_DIR, file), 'utf8')) as Report;

/** True if `keys` is already in ascending order (compared as tuples). */
function isSorted(keys: (string | number)[][]): boolean {
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1]!;
    const b = keys[i]!;
    const firstDiff = a.findIndex((value, j) => value !== b[j]);
    if (firstDiff !== -1 && a[firstDiff]! > b[firstDiff]!) return false;
  }
  return true;
}

describe('expected reports', () => {
  const repo = inject('fixtureRepo');
  const tags = execFileSync('git', ['-C', repo, 'tag', '--list'], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter((t) => t !== 'base' && !t.endsWith('-before'));

  it('exist for exactly the fixture change tags', () => {
    // Sort after removing `.json`: `variance-both.json` < `variance.json`, but `variance` < `variance-both`.
    expect(files.map((f) => f.replace(/\.json$/, '')).sort()).toEqual(tags.sort());
  });

  it.each(files)('%s has the right refs and SHAs', (file) => {
    const report = load(file);
    const sha = (ref: string) => execFileSync('git', ['-C', repo, 'rev-parse', ref], { encoding: 'utf8' }).trim();
    // A plain change is compared with `base`; a scenario with its own setup commit.
    const head = file.replace(/\.json$/, '');
    const expectedBase = report.base.ref === 'base' ? 'base' : `${head}-before`;
    expect(report.base).toEqual({ ref: expectedBase, sha: sha(expectedBase) });
    expect(report.head).toEqual({ ref: file.replace(/\.json$/, ''), sha: sha(report.head.ref) });
  });

  it.each(files)('%s keeps every list in the documented sort order', (file) => {
    const report = load(file);
    expect(isSorted(report.findings.map((f) => [f.export.file, f.export.name]))).toBe(true);
    expect(isSorted(report.globalImpact.map((g) => [g.file]))).toBe(true);
    expect(isSorted(report.untraced.map((u) => [u.file, u.line ?? 0, u.reason]))).toBe(true);
    for (const finding of report.findings) {
      expect(isSorted(finding.consumers.map((c) => [c.file]))).toBe(true);
      expect(isSorted(finding.tests.map((t) => [t.importsChangedName ? 0 : 1, t.colocated === true ? 0 : 1, t.nameMatch === undefined ? 1 : 0, t.distance, t.file]))).toBe(true);
    }
  });

  it.each(files)('%s summary matches its findings', (file) => {
    const report = load(file);
    const count = (s: string) => report.findings.filter((f) => f.severity === s).length;
    // Internal breaks whose every caller is updated are counted apart (decision #52).
    const callersUpdated = report.findings.filter((f) => f.callersUpdated).length;
    expect(report.summary.breaking).toBe(count('breaking') - callersUpdated);
    expect(report.summary.breakingCallersUpdated).toBe(callersUpdated === 0 ? undefined : callersUpdated);
    expect(report.summary.possiblyBreaking).toBe(count('possibly-breaking'));
    expect(report.summary.nonBreaking).toBe(count('non-breaking'));
  });

  it.each(files)('%s test distances equal the number of importer steps', (file) => {
    for (const finding of load(file).findings) {
      for (const test of finding.tests) {
        expect(test.distance).toBe(test.path.filter((step) => step.role === 'importer').length);
      }
    }
  });
});
