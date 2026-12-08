// Tests for stage 3: signature extraction and contract classification, first on the
// fixture changes, then on small hand-written before/after snippets for rules the fixture doesn't cover.
import { Project } from 'ts-morph';
import { describe, expect, inject, it } from 'vitest';
import { compareContracts } from '../src/contracts/compare.js';
import { diffCommits } from '../src/git/diff.js';
import { resolveCommit } from '../src/git/readAtRef.js';
import { getSourceFile, loadSnapshot } from '../src/repo/snapshot.js';
import { findTouchedExports } from '../src/symbols/changedExports.js';
import type { FileChange } from '../src/types.js';

const repo = inject('fixtureRepo');
const base = loadSnapshot(repo, resolveCommit(repo, 'base'));

function contractsForTag(tag: string) {
  const head = loadSnapshot(repo, resolveCommit(repo, tag));
  return diffCommits(repo, base.sha, head.sha)
    .filter((c) => c.category === 'source')
    .flatMap((c) => compareContracts(findTouchedExports(c, getSourceFile(base, c.path), getSourceFile(head, c.path))));
}

/** Compares two versions of a tiny file, treating every line as changed. */
function contractsForCode(before: string, after: string) {
  const parse = (code: string) =>
    new Project({ useInMemoryFileSystem: true, compilerOptions: { strict: true } }).createSourceFile('/a.ts', code);
  const everything = [{ start: 1, end: 10_000 }];
  const change: FileChange = { path: 'a.ts', status: 'modified', category: 'source', baseRanges: everything, headRanges: everything };
  return compareContracts(findTouchedExports(change, parse(before), parse(after))).flatMap((r) =>
    r.changes.map((c) => `${r.export.name}: ${c.rule} (${c.severity}): ${c.detail}`),
  );
}

describe('compareContracts on the fixture', () => {
  it('return-type: breaking return type change', () => {
    expect(contractsForTag('return-type')).toEqual([
      {
        export: {
          file: 'src/lib/math.ts', name: 'add', kind: 'function', status: 'modified',
          baseSignature: '(a: number, b: number) => number', headSignature: '(a: number, b: number) => string',
        },
        changes: [{ rule: 'return-type-changed', severity: 'breaking', detail: 'return type changed from `number` to `string`' }],
      },
    ]);
  });

  it('rename-export: one rename, not a remove plus an add', () => {
    const [result] = contractsForTag('rename-export');
    expect(result?.export).toMatchObject({ name: 'formatPrice', status: 'renamed', newName: 'formatCurrency' });
    expect(result?.changes.map((c) => c.rule)).toEqual(['export-renamed']);
  });

  it.each([
    ['optional-param', 'param-added-optional', '(amount: number, currency?: string) => string'],
    ['interface-field', 'member-added-required', '{ id: string; name: string; email: string }'],
    ['internal-helper', 'internal-helper-changed', '(values: number[]) => number'],
    ['plugin-change', 'body-only', '(name: string) => string'],
  ])('%s: %s', (tag, rule, headSignature) => {
    const [result] = contractsForTag(tag);
    expect(result?.changes.map((c) => c.rule)).toEqual([rule]);
    expect(result?.export.headSignature).toBe(headSignature);
  });

  it('comment-only: no contract change at all', () => {
    expect(contractsForTag('comment-only')).toEqual([]);
  });

  it('callers-updated: the rename, plus describeUser whose body now calls the new name', () => {
    expect(contractsForTag('callers-updated').map((r) => `${r.export.name}:${r.changes[0]?.rule}`)).toEqual([
      'formatPrice:export-renamed',
      'describeUser:body-only',
    ]);
  });
});

describe('compareContracts rules', () => {
  it('removed export and removed parameter are breaking', () => {
    expect(contractsForCode('export function f(a: number, b: number) {}\nexport const x = 1;', 'export function f(a: number) {}')).toEqual([
      'f: param-removed (breaking): parameter `b` was removed',
      'x: export-removed (breaking): export `x` was removed',
    ]);
  });

  it('optional -> required parameter is breaking; required -> optional is not', () => {
    expect(contractsForCode('export function f(a?: number, b: number = 1) {}', 'export function f(a: number, b?: number) {}')).toEqual([
      'f: param-made-required (breaking): parameter `a` is now required',
    ]);
    expect(contractsForCode('export function f(a: number) {}', 'export function f(a?: number) {}')).toEqual([
      'f: param-made-optional (non-breaking): parameter `a` is now optional',
    ]);
  });

  it('arrow-function consts are compared like functions', () => {
    expect(contractsForCode('export const f = (a: string) => a;', 'export const f = (a: number) => a;')).toEqual([
      'f: param-type-changed (breaking): parameter `a` type changed from `string` to `number`',
      'f: return-type-changed (breaking): return type changed from `string` to `number`',
    ]);
  });

  it('type aliases, class members and enums', () => {
    expect(contractsForCode('export type Id = string;', 'export type Id = string | number;')).toEqual([
      'Id: type-changed (possibly-breaking): type changed from `string` to `string | number`',
    ]);
    expect(contractsForCode('export class C { a = 1; private secret = 2; }', 'export class C { private secret = 3; }')).toEqual([
      'C: member-removed (breaking): member `a` was removed',
    ]);
    expect(contractsForCode('export enum E { A, B }', 'export enum E { A, B, C }')).toEqual([
      'E: member-added-required (possibly-breaking): required member `C: 2` was added',
    ]);
  });

  it('reads call signatures from the checker: predicates, asserts, function-type aliases', () => {
    expect(contractsForCode('export function ok(x: unknown): asserts x is string {}', 'export function ok(x: unknown): asserts x {}')).toEqual([
      'ok: return-type-changed (breaking): return type changed from `asserts x is string` to `asserts x`',
    ]);
    expect(contractsForCode('export type F = (a: string, b?: number) => void;', 'export type F = (a: string, b: number) => void;')).toEqual([
      'F: param-made-required (breaking): parameter `b` is now required',
    ]);
  });

  it('compares every call signature of overloads and of callable object types', () => {
    const overloads = (ret: string) => `export function f(a: string): ${ret};\nexport function f(a: number): ${ret};\nexport function f(a: unknown) { return a as never; }`;
    expect(contractsForCode(overloads('string'), overloads('number'))).toEqual([
      'f: type-changed (possibly-breaking): type changed from `{ (a: string) => string; (a: number) => string }` to `{ (a: string) => number; (a: number) => number }`',
    ]);
    expect(contractsForCode('export type T = { (a: string): void; label: string };', 'export type T = { (a: number): void; label: string };')).toEqual([
      'T: member-type-changed (breaking): member `(call)` changed from `(call): (a: string) => void` to `(call): (a: number) => void`',
    ]);
  });

  it('does not pair a removal and an addition with different signatures as a rename', () => {
    expect(contractsForCode('export function a(x: number) {}', 'export function b(x: string) {}')).toEqual([
      'a: export-removed (breaking): export `a` was removed',
    ]);
  });
});

describe('details whose types hold backticks (audit finding A1)', () => {
  it('a template literal type stays inside one code span', () => {
    const details = contractsForCode('export type Id = `id-${string}`;', 'export type Id = `id-${number}`;');
    expect(details.map((line) => line.replace(/ \([a-z-]+\)/, ''))).toEqual(['Id: type-changed: type changed from `` `id-${string}` `` to `` `id-${number}` ``']);
  });
});
