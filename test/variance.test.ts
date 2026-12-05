// Tests for variance: which way data flows through each exported type (polarity.ts), and
// the severity table that turns "widened/narrowed + input/output" into a verdict (variance.ts).
import { describe, expect, inject, it } from 'vitest';
import { computePolarity, polarityOf } from '../src/contracts/polarity.js';
import { varianceVerdict } from '../src/contracts/variance.js';
import { resolveCommit } from '../src/git/readAtRef.js';
import { getSourceFile, loadSnapshot } from '../src/repo/snapshot.js';
import { testMatcher } from '../src/repo/testFiles.js';
import { fileDeclarations } from '../src/symbols/declarations.js';

const repo = inject('fixtureRepo');

describe('computePolarity', () => {
  const snapshot = loadSnapshot(repo, resolveCommit(repo, 'variance-before'));
  const map = computePolarity(snapshot, testMatcher([]));
  const exports = fileDeclarations(getSourceFile(snapshot, 'src/lib/request.ts')!).exports;
  const of = (name: string) => polarityOf(map, exports.get(name)!);

  it('a parameter of an exported function is an input; its return type an output', () => {
    expect(of('RequestOptions')).toBe('in');
    expect(of('ResponseHook')).toBe('in');
  });

  it('a parameter of a callback that callers pass in flips back to output', () => {
    // request(…, onResponse?: ResponseHook) and ResponseHook = (info: ResponseInfo) => void
    expect(of('ResponseInfo')).toBe('out');
  });

  it('exported values are outputs', () => {
    expect(of('request')).toBe('out');
  });

  it('follows `extends` and imports through barrels, and ignores tests', () => {
    const dependent = loadSnapshot(repo, resolveCommit(repo, 'same-file-dependent-before'));
    const pricing = fileDeclarations(getSourceFile(dependent, 'src/lib/pricing.ts')!).exports;
    const polarity = computePolarity(dependent, testMatcher([]));
    expect(polarityOf(polarity, pricing.get('DisplayOptions')!)).toBe('in');
    expect(polarityOf(polarity, pricing.get('PriceOptions')!)).toBe('in'); // via `extends`
    const format = fileDeclarations(getSourceFile(dependent, 'src/lib/format.ts')!).exports;
    // `User` is an input of describeUser (through the barrel); test/format.test.ts doesn't count.
    expect(polarityOf(polarity, format.get('User')!)).toBe('in');
  });
});

describe('varianceVerdict', () => {
  it.each([
    ['member-type-changed', 'in', 'widened', 'non-breaking'],
    ['member-type-changed', 'in', 'narrowed', 'breaking'],
    ['return-type-changed', 'out', 'narrowed', 'non-breaking'],
    ['return-type-changed', 'out', 'widened', 'breaking'],
    ['type-changed', 'out', 'equivalent', 'non-breaking'],
    ['type-changed', 'in', 'unrelated', 'breaking'],
  ] as const)('%s, %s position, %s: %s', (rule, position, relation, severity) => {
    expect(varianceVerdict(rule, position, relation)?.severity).toBe(severity);
  });

  it('a new required member breaks builders (input), not readers (output)', () => {
    expect(varianceVerdict('member-added-required', 'in', undefined)?.severity).toBe('breaking');
    expect(varianceVerdict('member-added-required', 'out', undefined)?.severity).toBe('non-breaking');
  });

  it('a type used both ways: one-way-safe changes are possibly-breaking, unrelated ones breaking', () => {
    expect(varianceVerdict('member-type-changed', 'both', 'widened')?.severity).toBe('possibly-breaking');
    expect(varianceVerdict('return-type-changed', 'both', 'narrowed')?.severity).toBe('possibly-breaking');
    expect(varianceVerdict('type-changed', 'both', 'unrelated')?.severity).toBe('breaking');
    expect(varianceVerdict('member-added-required', 'both', undefined)).toBeUndefined(); // default is already possibly-breaking
  });

  it('keeps the default when the direction or types are unknown, or for other rules', () => {
    expect(varianceVerdict('member-type-changed', 'unknown', 'widened')).toBeUndefined();
    expect(varianceVerdict('member-type-changed', 'in', undefined)).toBeUndefined();
    expect(varianceVerdict('member-removed', 'in', 'widened')).toBeUndefined();
  });
});
