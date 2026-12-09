// Tests for stage 4: building the import graph (aliases, barrels, dynamic imports) and
// finding the direct importers of an export, with the evidence path.
import { Project } from 'ts-morph';
import { describe, expect, inject, it } from 'vitest';
import { buildGraph } from '../src/graph/buildGraph.js';
import { findDirectImporters } from '../src/graph/consumers.js';
import { resolveCommit } from '../src/git/readAtRef.js';
import { loadSnapshot, type Snapshot } from '../src/repo/snapshot.js';

const repo = inject('fixtureRepo');
const graph = buildGraph(loadSnapshot(repo, resolveCommit(repo, 'base')));
const importers = (file: string, name: string) => findDirectImporters(graph, file, name).map((r) => ({ file: r.file, path: r.path }));

/** A snapshot built from in-memory files, for graph shapes the fixture doesn't have. */
function snapshotOf(files: Record<string, string>): Snapshot {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true } });
  for (const [path, text] of Object.entries(files)) project.createSourceFile(`/repo/${path}`, text);
  return { sha: 'test', project, codeFiles: Object.keys(files).sort(), skipped: [] };
}

describe('buildGraph', () => {
  it('resolves the @lib path alias', () => {
    const edge = graph.importersOf.get('src/lib/math.ts')?.find((e) => e.importer === 'src/services/cart.ts');
    expect(edge).toMatchObject({ specifier: '@lib/math', kind: 'import', bindings: [{ imported: 'add', local: 'add' }] });
  });

  it('detects the barrel and its renaming re-export', () => {
    expect([...graph.barrels]).toEqual(['src/lib/index.ts']);
    const edge = graph.importersOf.get('src/lib/math.ts')?.find((e) => e.importer === 'src/lib/index.ts');
    expect(edge?.bindings).toEqual([{ imported: 'add', local: 'add' }, { imported: 'multiply', local: 'times' }]);
  });

  it('records the non-literal dynamic import with its folder prefix', () => {
    expect(graph.dynamicImports).toEqual([
      { file: 'src/loader.ts', line: 4, expression: './plugins/${name}', prefix: 'src/plugins/' },
    ]);
  });
});

describe('findDirectImporters', () => {
  it('follows the alias to cart.ts and finds the direct test import', () => {
    expect(importers('src/lib/math.ts', 'add')).toEqual([
      {
        file: 'src/services/cart.ts',
        path: [
          { file: 'src/lib/math.ts', name: 'add', role: 'origin' },
          { file: 'src/services/cart.ts', name: 'add', role: 'importer', specifier: '@lib/math' },
        ],
      },
      {
        file: 'test/math.test.ts',
        path: [
          { file: 'src/lib/math.ts', name: 'add', role: 'origin' },
          { file: 'test/math.test.ts', name: 'add', role: 'importer', specifier: '../src/lib/math' },
        ],
      },
    ]);
  });

  it('follows `multiply as times` through the barrel under its new name', () => {
    expect(importers('src/lib/math.ts', 'multiply').map((r) => [r.file, r.path.map((s) => s.name).join(' > ')])).toEqual([
      ['src/services/report.ts', 'multiply > times > times'],
      ['test/format.test.ts', 'multiply > times > times'],
    ]);
  });

  it('follows `export *` and only picks files that import that name', () => {
    expect(importers('src/lib/format.ts', 'formatPrice').map((r) => r.file)).toEqual(['src/services/profile.ts']);
    expect(importers('src/lib/format.ts', 'User').map((r) => r.file)).toEqual(['src/services/profile.ts', 'test/format.test.ts']);
  });

  it('handles namespace imports, `export * as`, and cycles', () => {
    const g = buildGraph(snapshotOf({
      'a.ts': "export const x = 1; export * from './b';",
      'b.ts': "export * from './a'; export * as ns from './a';",
      'c.ts': "import * as A from './a'; A.x;",
      'd.ts': "import { ns } from './b'; ns.x;",
    }));
    // b.ts is a pure barrel (not a consumer); the a -> b -> a cycle must not list a.ts itself.
    expect(findDirectImporters(g, 'a.ts', 'x').map((r) => r.file)).toEqual(['c.ts', 'd.ts']);
  });

  it('a file that imports the name AND loads the whole module is not "namespace only"', () => {
    // Found by the consumer benchmark on ky's test/retry.ts: `import ky from '../source/index.js'`
    // plus a later `await import('../source/index.js')`. Both edges give the same path, so which
    // one was kept depended on edge order, and the by-name import could be lost.
    const g = buildGraph(snapshotOf({
      'a.ts': 'export const x = 1;',
      'dynamic-first.ts': "async function f() { await import('./a'); }\nimport { x } from './a'; x;",
      'static-first.ts': "import { x } from './a'; x;\nasync function f() { await import('./a'); }",
      'only-dynamic.ts': "async function f() { const m = await import('./a'); m.x; }",
      'b.ts': 'export default 1;',
      // ky's shape: the default import is renamed (`ky`), so the two paths differ only in the
      // last step's name, and the alphabetical tie-break alone would pick `default` (the import()).
      'renamed-default.ts': "import ky from './b'; ky;\nasync function f() { await import('./b'); }",
    }));
    const reaches = findDirectImporters(g, 'a.ts', 'x');
    expect(reaches.map((r) => [r.file, r.viaNamespace])).toEqual([
      ['dynamic-first.ts', false],
      ['only-dynamic.ts', true],
      ['static-first.ts', false],
    ]);
    const defaults = findDirectImporters(g, 'b.ts', 'default');
    expect(defaults.map((r) => [r.file, r.viaNamespace, r.path.at(-1)?.name])).toEqual([['renamed-default.ts', false, 'ky']]);
  });

  it('import-then-export entry files are barrels (decision #66, revisiting #22)', () => {
    // zod's src/index.ts: `import * as z from './external'; export * from './external'; export { z, z as default };`
    const g = buildGraph(snapshotOf({
      'a.ts': 'export const x = 1; export const y = 2;',
      'entry.ts': "import * as z from './a';\nexport * from './a';\nexport { z, z as default };",
      'named-entry.ts': "import { x } from './a';\nexport { x };",
      'with-code.ts': "import { x } from './a';\nexport { x };\nexport const version = 1;",
      'unexported-import.ts': "import { y } from './a';\nexport * from './a';",
      'app.ts': "import { z } from './entry';\nz.x;",
    }));
    expect([...g.barrels].sort()).toEqual(['entry.ts', 'named-entry.ts']);
    // entry.ts is a path step now, not a consumer; app.ts still reaches x through it.
    expect(findDirectImporters(g, 'a.ts', 'x').map((r) => [r.file, r.usage])).toEqual([
      ['app.ts', 'confirmed'],
      // It imports only `y`; `export * from './a'` passes `x` on without using it (decision #72).
      ['unexported-import.ts', 're-exports'],
      ['with-code.ts', 'confirmed'],
    ]);
  });

  it('follows `import()` types: a qualified one names the export, a bare one takes the module', () => {
    // Found by the consumer benchmark on xstate: `import('../src').AnyStateConfig['_nodes']` in a test.
    const g = buildGraph(snapshotOf({
      'a.ts': 'export interface X { n: number } export interface Y {}',
      'named.ts': "export type N = import('./a').X['n'];",
      'other-name.ts': "export type O = import('./a').Y;",
      'whole.ts': "export type W = typeof import('./a');",
    }));
    expect(findDirectImporters(g, 'a.ts', 'X').map((r) => [r.file, r.viaNamespace, r.path.at(-1)?.specifier])).toEqual([
      ['named.ts', false, './a'],
      ['whole.ts', true, './a'],
    ]);
  });

  it('follows an `export { x }` of an imported x under its new name (decision #44)', () => {
    const g = buildGraph(snapshotOf({
      'base.ts': 'export const jsx = 1;',
      'index.ts': "import { jsx } from './base'; export const version = 1; export { jsx, jsx as createElement };",
      'app.ts': "import { createElement } from './index'; createElement;",
    }));
    const reaches = findDirectImporters(g, 'base.ts', 'jsx');
    expect(reaches.map((r) => r.file)).toEqual(['app.ts', 'index.ts']);
    // index.ts's use is its import (name `jsx`), not the export line
    expect(reaches.find((r) => r.file === 'index.ts')?.path.at(-1)?.name).toBe('jsx');
    expect(reaches.find((r) => r.file === 'app.ts')?.path.map((step) => step.name)).toEqual(['jsx', 'createElement', 'createElement']);
  });
});
