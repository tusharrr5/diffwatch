// Unit tests for src/contracts/polarity.ts on small in-memory projects, one direction rule per test
// (decision #30). Added after mutation testing (docs/BENCHMARK_RESULTS.md, Q4) showed the class,
// arrow-function, callback and alias rules were only reached indirectly, or not at all.
import { Project } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import { computePolarity, flip, polarityOf, type Polarity } from '../src/contracts/polarity.js';
import { getSourceFile, type Snapshot } from '../src/repo/snapshot.js';
import { testMatcher } from '../src/repo/testFiles.js';
import { fileDeclarations } from '../src/symbols/declarations.js';

function snapshotOf(files: Record<string, string>): Snapshot {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  for (const [path, text] of Object.entries(files)) project.createSourceFile(`/repo/${path}`, text);
  return { sha: 'test', project, codeFiles: Object.keys(files).sort(), skipped: [] };
}

/** Polarity of each named export of `file`, with types declared in `files`. */
function polarities(files: Record<string, string>, file = 'a.ts'): (name: string) => Polarity {
  const snapshot = snapshotOf(files);
  const map = computePolarity(snapshot, testMatcher([]));
  const exports = fileDeclarations(getSourceFile(snapshot, file)!).exports;
  return (name) => polarityOf(map, exports.get(name)!);
}

describe('computePolarity', () => {
  it('a parameter is an input, a return type an output, a type used as both is both', () => {
    const of = polarities({
      'a.ts': `export interface In {} export interface Out {} export interface Both {}
        export function f(i: In, b: Both): Out { return {}; }
        export function g(): Both { return {}; }`,
    });
    expect([of('In'), of('Out'), of('Both')]).toEqual(['in', 'out', 'both']);
  });

  it('a type no exported value mentions is unknown', () => {
    const of = polarities({ 'a.ts': 'export interface Lonely { n: number }' });
    expect(of('Lonely')).toBe('unknown');
  });

  it('an arrow function or function expression in an exported const counts like a function', () => {
    const of = polarities({
      'a.ts': `export interface A {} export interface B {}
        export const f = (a: A) => 1;
        export const g = function (): B { return {}; };`,
    });
    expect([of('A'), of('B')]).toEqual(['in', 'out']);
  });

  it('a const with a type annotation outputs that type; its initializer is not walked', () => {
    const of = polarities({
      'a.ts': `export interface Config {} export interface Ignored {}
        export const c: Config = {};
        export const d = { x: (i: Ignored) => 1 };`,
    });
    expect([of('Config'), of('Ignored')]).toEqual(['out', 'unknown']);
  });

  it('a class: public members count, private and protected members do not; constructor params are inputs', () => {
    const of = polarities({
      'a.ts': `export interface Prop {} export interface Arg {} export interface Ret {} export interface Ctor {}
        export interface Secret {} export interface Guarded {}
        export class K {
          p: Prop = {};
          private s: Secret = {};
          protected g(x: Guarded) {}
          constructor(c: Ctor) {}
          m(a: Arg): Ret { return {}; }
        }`,
    });
    expect([of('Prop'), of('Arg'), of('Ret'), of('Ctor'), of('Secret'), of('Guarded')]).toEqual(['out', 'in', 'out', 'in', 'unknown', 'unknown']);
  });

  it('a callback parameter flips twice: what the callback receives is an output', () => {
    const of = polarities({
      'a.ts': `export interface Event {} export interface Result {}
        export function on(listener: (event: Event) => Result): void {}`,
    });
    expect([of('Event'), of('Result')]).toEqual(['out', 'in']);
  });

  it('members, `extends` and alias bodies inherit the direction they are used in', () => {
    const of = polarities({
      'a.ts': `export interface Retry {} export interface Base {} export interface Inner {}
        export interface Options extends Base { retry: Retry }
        export type Wrapped = { inner: Inner };
        export function f(o: Options): Wrapped { return { inner: {} }; }`,
    });
    expect([of('Retry'), of('Base'), of('Inner')]).toEqual(['in', 'in', 'out']);
  });

  it('a class used as a type is walked like the class value', () => {
    const of = polarities({
      'a.ts': `export interface Field {}
        class Model { field: Field = {}; }
        export function f(m: Model) {}`,
    });
    expect(of('Field')).toBe('in');
  });

  it('follows an imported type through its alias to the declaring file', () => {
    const of = polarities(
      {
        'types.ts': 'export interface Opts {}',
        'a.ts': "import type { Opts } from './types'; export function f(o: Opts) {}",
      },
      'types.ts',
    );
    expect(of('Opts')).toBe('in');
  });

  it('exports of test files are not seeds', () => {
    const snapshot = snapshotOf({
      'a.ts': 'export interface Opts {}',
      'a.test.ts': "import type { Opts } from './a'; export function helper(o: Opts) {}",
    });
    const map = computePolarity(snapshot, testMatcher([]));
    const exports = fileDeclarations(getSourceFile(snapshot, 'a.ts')!).exports;
    expect(polarityOf(map, exports.get('Opts')!)).toBe('unknown');
  });
});

describe('polarityOf', () => {
  it('a value is always an output; an enum is unknown (it keeps fixed severities)', () => {
    const of = polarities({ 'a.ts': 'export const v = 1; export enum E { A }' });
    expect([of('v'), of('E')]).toEqual(['out', 'unknown']);
  });
});

describe('flip', () => {
  it('swaps in and out, and leaves both and unknown alone', () => {
    expect([flip('in'), flip('out'), flip('both'), flip('unknown')]).toEqual(['out', 'in', 'both', 'unknown']);
  });
});
