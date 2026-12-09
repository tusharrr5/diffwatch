// Regression tests for namespace usage (decision #65): a file that takes a whole module
// (`import * as A`, `export * as ns`, `import()`, `require()`) is a consumer of one export only
// if it reaches that export's name. Written before the implementation; one case per line of the plan.
//   confirmed     a static access reaches the export (A.x, A["x"], const { x } = A, typeof A.x, ...)
//   potential     a namespace that CONTAINS the export escapes (register(I.ns))
//   whole-module  the namespace object itself escapes (f(A), return A, { ...A }, typeof A)
//   unresolved    the access can't be known statically (A[key])
//   (not listed)  every access reaches other names, or there is none
import { Project } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../src/graph/buildGraph.js';
import { findDirectImporters } from '../src/graph/consumers.js';
import { findTests, importsChangedName } from '../src/impact/tests.js';
import type { Snapshot } from '../src/repo/snapshot.js';

function snapshotOf(files: Record<string, string>): Snapshot {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true, jsx: 4 /* react-jsx */ } });
  for (const [path, text] of Object.entries(files)) project.createSourceFile(`/repo/${path}`, text);
  return { sha: 'test', project, codeFiles: Object.keys(files).sort(), skipped: [] };
}

const ORIGIN = {
  'a.ts': 'export const x = 1; export const y = 2; export interface I { n: number } export function f(v: unknown) { return v; }',
  // A barrel that publishes `a.ts` both flat and as the namespace `ns`.
  'index.ts': "export * as ns from './a'; export * from './a';",
};

/** usage of every file that reaches `name`, as { file: usage }; files not listed don't reach it. */
function usages(files: Record<string, string>, name = 'x'): Record<string, string> {
  const graph = buildGraph(snapshotOf({ ...ORIGIN, ...files }));
  // `?? 'NO USAGE'`: toEqual ignores undefined values, which would let a missing field pass as "not listed".
  return Object.fromEntries(findDirectImporters(graph, 'a.ts', name).map((r) => [r.file, r.usage ?? 'NO USAGE']));
}

const NS = "import * as A from './a';\n";
const use = 'declare function use(v: unknown): void;\n';

describe('namespace imports: confirmed', () => {
  it.each([
    ['static property access', `${NS}A.x;`],
    ['optional chaining', `${NS}A?.x;`],
    ['string-literal element access', `${NS}A["x"];`],
    ['template-literal element access', `${NS}A[\`x\`];`],
    ['parentheses and non-null', `${NS}(A)!.x;`],
    ['destructuring', `${NS}const { x } = A;`],
    ['renamed destructuring', `${NS}const { x: renamed } = A; renamed;`],
    ['alias of the namespace', `${NS}const B = A; B.x;`],
    ['alias of an alias', `${NS}const B = A; const C = B; C.x;`],
    ['value-level typeof of the member', `${NS}type T = typeof A.x;`],
    // An alias of the member reads it when the module loads, used again or not (fp-ts `Map.ts`).
    ['an exported alias of the member', `${NS}export const e = A.x;`],
    ['a typed exported alias of the member', `${NS}export const e: number = A.x;`],
    ['an unused alias of the member', `${NS}const e = A.x;`],
  ])('%s', (_, text) => {
    expect(usages({ 'u.ts': text })).toEqual({ 'u.ts': 'confirmed' });
  });

  it('a type-level qualified name (A.I)', () => {
    expect(usages({ 'u.ts': `${NS}let v: A.I;` }, 'I')).toEqual({ 'u.ts': 'confirmed' });
  });

  it('a JSX tag (<A.f />)', () => {
    expect(usages({ 'u.tsx': `${NS}const el = <A.f />;` }, 'f')).toEqual({ 'u.tsx': 'confirmed' });
  });

  it('a named import is confirmed without looking at its uses', () => {
    expect(usages({ 'u.ts': "import { x } from './a';" })).toEqual({ 'u.ts': 'confirmed' });
  });
});

describe('namespace imports: not a consumer', () => {
  it.each([
    ['another member only', `${NS}A.y;`],
    ['an unused namespace import', NS],
    ['destructuring another member', `${NS}const { y } = A;`],
    ['an alias that reaches another member', `${NS}const B = A; B.y;`],
    ['a shadowing parameter of the same name', `${NS}function g(A: { x: number }) { return A.x; } A.y;`],
    ['a shadowing local of the same name', `${NS}{ const A = { x: 1 }; A.x; }`],
    ['an unused alias of the namespace', `${NS}const B = A;`],
    ['an unused alias of a nested namespace', "import * as I from './index';\nconst n = I.ns;"],
  ])('%s', (_, text) => {
    expect(usages({ 'u.ts': text })).toEqual({});
  });
});

describe('namespace imports: escapes and dynamic access', () => {
  it.each([
    ['passed to a function', `${NS}${use}use(A);`, 'whole-module'],
    ['returned from a function', `${NS}export function h() { return A; }`, 'whole-module'],
    ['stored in an object', `${NS}export const o = { k: A };`, 'whole-module'],
    ['stored by shorthand', `${NS}export const o = { A };`, 'whole-module'],
    ['spread', `${NS}export const o = { ...A };`, 'whole-module'],
    ['rest of a destructuring', `${NS}${use}const { y, ...rest } = A; use(rest);`, 'whole-module'],
    ['exported as default', `${NS}export default A;`, 'whole-module'],
    ['typeof the whole namespace', `${NS}type T = typeof A;`, 'whole-module'],
    ['a non-literal element access', `${NS}declare const k: 'x' | 'y'; A[k];`, 'unresolved'],
  ])('%s', (_, text, expected) => {
    expect(usages({ 'u.ts': text })).toEqual({ 'u.ts': expected });
  });

  it('a confirmed access wins over an escape in the same file', () => {
    expect(usages({ 'u.ts': `${NS}${use}use(A); A.x;` })).toEqual({ 'u.ts': 'confirmed' });
  });

  it('records where and why the use is uncertain', () => {
    const graph = buildGraph(snapshotOf({ ...ORIGIN, 'u.ts': `${NS}${use}\nuse(A);` }));
    const reach = findDirectImporters(graph, 'a.ts', 'x').find((r) => r.file === 'u.ts');
    expect(reach?.usageDetail).toBe('the namespace `A` is used as a whole at line 4, so any of its exports may be used');
  });
});

describe('re-exported namespaces', () => {
  it.each([
    ['a named import of the namespace export', "import { ns } from './index';\nns.x;", 'confirmed'],
    ['a renamed named import, then destructured', "import { ns as N } from './index';\nconst { x } = N;", 'confirmed'],
    ['nested access through a namespace import', "import * as I from './index';\nI.ns.x;", 'confirmed'],
    ['the flat re-export through a namespace import', "import * as I from './index';\nI.x;", 'confirmed'],
    ['the inner namespace escapes (potential)', `import * as I from './index';\n${use}use(I.ns);`, 'potential'],
  ])('%s', (_, text, expected) => {
    expect(usages({ 'u.ts': text })).toEqual({ 'u.ts': expected });
  });

  it('nested access to another member is not a consumer', () => {
    expect(usages({ 'u.ts': "import * as I from './index';\nI.ns.y; I.y;" })).toEqual({});
  });
});

describe('dynamic import() and require()', () => {
  it.each([
    ['awaited into a variable', "async function g() { const m = await import('./a'); m.x; }", 'confirmed'],
    ['awaited and destructured', "async function g() { const { x } = await import('./a'); }", 'confirmed'],
    ['accessed directly', "async function g() { (await import('./a')).x; }", 'confirmed'],
    ['handed to .then()', "import('./a').then((m) => m);", 'whole-module'],
    ['require() into a variable', "const r = require('./a'); r.x;", 'confirmed'],
  ])('%s', (_, text, expected) => {
    expect(usages({ 'u.ts': text })).toEqual({ 'u.ts': expected });
  });

  it.each([
    ['accessing another member', "async function g() { (await import('./a')).y; }"],
    ['a bare import() for side effects', "async function g() { await import('./a'); }"],
  ])('%s is not a consumer', (_, text) => {
    expect(usages({ 'u.ts': text })).toEqual({});
  });
});

describe('ranking is unchanged by this analysis (decision #40)', () => {
  it('a confirmed namespace access still counts as reaching through a namespace', () => {
    const graph = buildGraph(snapshotOf({ ...ORIGIN, 'u.ts': `${NS}A.x;` }));
    expect(findDirectImporters(graph, 'a.ts', 'x').map((r) => [r.file, r.usage, r.viaNamespace])).toEqual([['u.ts', 'confirmed', true]]);
  });
});

describe('beyond the first hop', () => {
  it('a test reached through an unconfirmed consumer says which file the uncertainty comes from', async () => {
    const { findTests } = await import('../src/impact/tests.js');
    const { testMatcher } = await import('../src/repo/testFiles.js');
    const graph = buildGraph(snapshotOf({ ...ORIGIN, 'u.ts': `${NS}${use}\nuse(A);\nexport const k = 1;`, 'u.test.ts': "import { k } from './u'; k;" }));
    const direct = findDirectImporters(graph, 'a.ts', 'x');
    const test = findTests(graph, direct, testMatcher([])).find((t) => t.file === 'u.test.ts');
    expect([test?.usage, test?.usageDetail]).toEqual([
      'whole-module',
      'through `u.ts`: the namespace `A` is used as a whole at line 4, so any of its exports may be used',
    ]);
  });
});

describe('a test names the export when it imports it, or uses it through a namespace (decision #69)', () => {
  /** importsChangedName for every file that reaches `x`. */
  function named(files: Record<string, string>): Record<string, boolean> {
    const direct = findDirectImporters(buildGraph(snapshotOf({ ...ORIGIN, ...files })), 'a.ts', 'x');
    return Object.fromEntries(direct.map((r) => [r.file, importsChangedName(direct, r.file)]));
  }

  it('a named import names it', () => {
    expect(named({ 't.test.ts': "import { x } from './a';\nx;" })).toEqual({ 't.test.ts': true });
  });

  it('a confirmed use through a namespace names it', () => {
    expect(named({ 't.test.ts': `${NS}${use}use(A.x);` })).toEqual({ 't.test.ts': true });
  });

  it('a namespace used as a whole does not name it', () => {
    expect(named({ 't.test.ts': `${NS}${use}use(A);` })).toEqual({ 't.test.ts': false });
  });

  it('a member chosen at run time does not name it', () => {
    expect(named({ 't.test.ts': `${NS}${use}declare const k: string;\nuse(A[k]);` })).toEqual({ 't.test.ts': false });
  });

  it('a file that does not reach the export is not named', () => {
    expect(importsChangedName([], 't.test.ts')).toBe(false);
  });
});

describe('import x = require() is a namespace import (decision #71)', () => {
  const EQ = "import B = require('./a');\n";
  it.each([
    ['property access', `${EQ}B.x;`, 'x', 'confirmed'],
    ['a type-level qualified name', `${EQ}let v: B.I;`, 'I', 'confirmed'],
    ['an alias of the member', `${EQ}export const e = B.x;`, 'x', 'confirmed'],
    ['used as a whole', `${EQ}${use}use(B);`, 'x', 'whole-module'],
    ['a member chosen at run time', `${EQ}${use}declare const k: string;\nuse(B[k]);`, 'x', 'unresolved'],
  ])('%s', (_, text, name, usage) => {
    expect(usages({ 'u.ts': text }, name)).toEqual({ 'u.ts': usage });
  });

  it('another member only: not a consumer', () => {
    expect(usages({ 'u.ts': `${EQ}B.y;` })).toEqual({});
  });

  it('a type-only import-equals counts the same', () => {
    expect(usages({ 'u.ts': "import type B = require('./a');\nlet v: B.I;" }, 'I')).toEqual({ 'u.ts': 'confirmed' });
  });

  it('export import B = require() re-exports the namespace: its importers are traced through it', () => {
    const files = { 'pub.ts': "export import B = require('./a');", 'u.ts': "import { B } from './pub';\nB.x;" };
    expect(usages(files)).toEqual({ 'u.ts': 'confirmed' });
  });

  it('a module path that does not resolve adds no edge', () => {
    expect(usages({ 'u.ts': "import B = require('./missing');\nB.x;" })).toEqual({});
  });
});

describe('re-exports are exposure, not use (decision #72)', () => {
  it.each([
    ['a named re-export in a file with code', "export { x } from './a';\nexport const v = 1;"],
    ['export * in a file with code', "export * from './a';\nexport const v = 1;"],
    ['a namespace re-export in a file with code', "export * as ns from './a';\nexport const v = 1;"],
  ])('%s', (_, text) => {
    expect(usages({ 'r.ts': text })).toEqual({ 'r.ts': 're-exports' });
  });

  it('a file that re-exports it AND uses it is a confirmed consumer', () => {
    expect(usages({ 'r.ts': "import { x } from './a';\nexport { x } from './a';\nconsole.log(x);" })).toEqual({ 'r.ts': 'confirmed' });
  });

  it('the re-export edge is kept: files importing it from the re-exporter are still traced', () => {
    const files = { 'r.ts': "export { x } from './a';\nexport const v = 1;", 'u.ts': "import { x } from './r';\nx;" };
    expect(usages(files)).toEqual({ 'r.ts': 're-exports', 'u.ts': 'confirmed' });
  });

  it("importers of a re-exporter's OTHER names are not reached through it", () => {
    const graph = buildGraph(snapshotOf({ ...ORIGIN, 'r.ts': "export { x } from './a';\nexport const v = 1;", 'r.test.ts': "import { v } from './r';\nv;" }));
    const direct = findDirectImporters(graph, 'a.ts', 'x');
    expect(findTests(graph, direct, (f) => f.endsWith('.test.ts')).map((t) => t.file)).toEqual([]);
  });
});
