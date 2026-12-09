// Unit tests for impact/callersUpdated.ts: when an internal breaking change has every caller
// updated in the PR, so it leaves the headline's breaking count (decision #52).
import { describe, expect, it } from 'vitest';
import { allCallersUpdated } from '../src/impact/callersUpdated.js';
import type { Consumer, Finding, TestHit } from '../src/types.js';

const consumer = (status: Consumer['status']): Consumer => ({ file: 'src/a.ts', path: [], status });
const test = (status: Consumer['status'], importsChangedName: boolean): TestHit => ({ ...consumer(status), file: 'test/a.test.ts', importsChangedName, distance: 1 });

function finding(over: Partial<Finding>): Finding {
  return {
    id: 'src/lib/x.ts#x',
    export: { file: 'src/lib/x.ts', name: 'x', kind: 'function', status: 'modified' },
    severity: 'breaking',
    changes: [],
    visibility: 'internal',
    consumers: [consumer('updated-in-pr')],
    tests: [],
    ...over,
  } as Finding;
}

describe('allCallersUpdated', () => {
  it('internal, breaking, every consumer updated in the PR: yes', () => {
    expect(allCallersUpdated(finding({}))).toBe(true);
    expect(allCallersUpdated(finding({ consumers: [consumer('updated-in-pr'), consumer('updated-in-pr')] }))).toBe(true);
  });

  it('one consumer still needs review: no', () => {
    expect(allCallersUpdated(finding({ consumers: [consumer('updated-in-pr'), consumer('needs-review')] }))).toBe(false);
  });

  it('a test that imports the name and was not updated is a caller too: no', () => {
    expect(allCallersUpdated(finding({ tests: [test('needs-review', true)] }))).toBe(false);
    // A test that only reaches it through other files doesn't call it.
    expect(allCallersUpdated(finding({ tests: [test('needs-review', false)] }))).toBe(true);
    expect(allCallersUpdated(finding({ tests: [test('updated-in-pr', true)] }))).toBe(true);
  });

  it('a re-exporter is a caller (decision #72): a removal or rename breaks its re-export', () => {
    const reExporter: Consumer = { ...consumer('needs-review'), file: 'src/r.ts', usage: 're-exports' };
    expect(allCallersUpdated(finding({ consumers: [consumer('updated-in-pr'), reExporter] }))).toBe(false);
    expect(allCallersUpdated(finding({ consumers: [consumer('updated-in-pr'), { ...reExporter, status: 'updated-in-pr' }] }))).toBe(true);
  });

  it('no consumer at all: no, because there is no evidence (a same-file export may still use it)', () => {
    expect(allCallersUpdated(finding({ consumers: [] }))).toBe(false);
    expect(allCallersUpdated(finding({ consumers: [], tests: [test('updated-in-pr', true)] }))).toBe(true);
  });

  it('public or unknown: no, since users outside the repo may call it; not breaking: no', () => {
    expect(allCallersUpdated(finding({ visibility: 'public' }))).toBe(false);
    expect(allCallersUpdated(finding({ visibility: 'unknown' }))).toBe(false);
    expect(allCallersUpdated(finding({ severity: 'possibly-breaking' }))).toBe(false);
  });
});
