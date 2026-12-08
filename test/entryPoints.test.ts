// Unit tests for repo/entryPoints.ts: reading entry points from package.json and guessing the
// source file behind build output, plus picking the package a file belongs to.
import { describe, expect, it } from 'vitest';
import { packageFrom, packageOf, resolvePackageImport } from '../src/repo/entryPoints.js';

const code = new Set(['src/index.ts', 'src/v4/index.ts', 'source/index.ts', 'packages/zod/src/index.ts', 'lib/main.js']);

describe('packageFrom', () => {
  it('maps build output back to source: dist/ -> src/, .js and .d.ts -> .ts', () => {
    const pkg = packageFrom('', JSON.stringify({ main: './dist/index.js', types: './dist/index.d.ts' }), code);
    expect(pkg).toEqual({
      dir: '',
      declared: true,
      entries: ['src/index.ts'],
      subpaths: new Map([['.', 'src/index.ts']]),
      patterns: [],
      entriesFrom: 'package.json',
      private: false,
      exported: [{ subpath: '.', sources: ['src/index.ts'] }],
    });
  });

  it('reads every condition and subpath of exports, and tries source/ (ky layout)', () => {
    const exports = { '.': { types: './distribution/index.d.ts', default: './distribution/index.js' }, './v4': { import: './dist/v4/index.js' } };
    const kyCode = new Set(['source/index.ts', 'source/v4/index.ts']);
    expect(packageFrom('', JSON.stringify({ exports }), kyCode).entries).toEqual(['source/index.ts', 'source/v4/index.ts']);
    // src/ is tried before source/
    expect(packageFrom('', JSON.stringify({ exports }), code).entries).toEqual(['src/index.ts', 'src/v4/index.ts']);
  });

  it('uses a path that already is a source file, relative to the package folder (zod layout)', () => {
    const exports = { '.': { '@zod/source': './src/index.ts', import: './index.js' } };
    expect(packageFrom('packages/zod', JSON.stringify({ exports }), code).entries).toEqual(['packages/zod/src/index.ts']);
  });

  it('keeps a plain JS entry as it is', () => {
    expect(packageFrom('', JSON.stringify({ main: './lib/main.js' }), code).entries).toEqual(['lib/main.js']);
  });

  it('no entry fields: declares nothing (an app); unmappable entries: declared but empty', () => {
    expect(packageFrom('', JSON.stringify({ name: 'app', private: true }), code)).toMatchObject({ dir: '', declared: false, entries: [], name: 'app', private: true });
    expect(packageFrom('', JSON.stringify({ main: './build/server.cjs' }), code)).toMatchObject({ dir: '', declared: true, entries: [], exported: [{ subpath: '.', sources: [] }] });
  });

  it('maps subpath patterns to every source file they publish, nested ones too, but not tests (decision #43)', () => {
    const honoCode = new Set(['src/index.ts', 'src/utils/body.ts', 'src/utils/jwt/jwt.ts', 'src/utils/body.test.ts', 'src/helper/x.ts']);
    const isTest = (file: string) => file.includes('.test.');
    const exports = { '.': './dist/index.js', './utils/*': { types: './dist/types/utils/*.d.ts', import: './dist/utils/*.js' } };
    const hono = packageFrom('', JSON.stringify({ name: 'hono', exports }), honoCode, isTest);
    expect(hono.entries).toEqual(['src/index.ts', 'src/utils/body.ts', 'src/utils/jwt/jwt.ts']);
    expect(resolvePackageImport([hono], 'hono/utils/body', honoCode)).toBe('src/utils/body.ts');
    expect(resolvePackageImport([hono], 'hono/utils/jwt/jwt', honoCode)).toBe('src/utils/jwt/jwt.ts');
    expect(resolvePackageImport([hono], 'hono/utils/nope', honoCode)).toBeUndefined();
  });

  it('skips broken JSON and targets with two stars', () => {
    expect(packageFrom('', JSON.stringify({ exports: { './*': './dist/*/*.js' } }), code).declared).toBe(false);
    expect(packageFrom('', '{ not json', code).declared).toBe(false);
  });
});

// One test per cause the packaging corpus found (docs/benchmark.md, T–Y; decision #49).
// Each uses the shape of the real package.json that exposed it.
describe('build output -> source guesses found by the packaging corpus', () => {
  const map = (json: object, files: string[], dir = '') => {
    const pkg = packageFrom(dir, JSON.stringify(json), new Set(files));
    return Object.fromEntries(pkg.exported.map(({ subpath, sources }) => [subpath, sources.join(',')]));
  };

  it('T: main/types without ./ count, as Node and TypeScript read them (yup); exports still need ./', () => {
    expect(map({ main: 'lib/index.js', module: 'lib/index.esm.js' }, ['src/index.ts'])).toEqual({ '.': 'src/index.ts' });
    expect(map({ types: 'dist/index.d.ts' }, ['src/index.ts'])).toEqual({ '.': 'src/index.ts' });
    expect(packageFrom('', JSON.stringify({ exports: { '.': 'dist/index.js' } }), new Set(['src/index.ts'])).declared).toBe(false);
  });

  it('U: .mjs/.cjs and .d.mts/.d.cts come from .ts too (trpc); an .mts source still wins', () => {
    const exports = {
      '.': { import: { types: './dist/index.d.mts', default: './dist/index.mjs' }, require: { types: './dist/index.d.cts', default: './dist/index.cjs' } },
      './http': { import: './dist/http.mjs', require: './dist/http.cjs' },
      './rpc': { require: { types: './dist/rpc.d.cts' } },
    };
    expect(map({ exports }, ['src/index.ts', 'src/http.tsx', 'src/rpc.ts'])).toEqual({ '.': 'src/index.ts', './http': 'src/http.tsx', './rpc': 'src/rpc.ts' });
    expect(map({ exports }, ['src/index.ts', 'src/index.mts'])).toMatchObject({ '.': 'src/index.mts' });
  });

  it('V: bundler format words before the extension are dropped (neverthrow, xstate)', () => {
    const exports = { '.': { import: './dist/index.es.js', require: './dist/index.cjs.js' }, './dev': './dist/dev.development.esm.js', './browser': './dist/b.esm-browser.prod.js' };
    expect(map({ exports }, ['src/index.ts', 'src/dev.ts', 'src/b.ts'])).toEqual({ '.': 'src/index.ts', './dev': 'src/dev.ts', './browser': 'src/b.ts' });
    // A real file with that name wins over the guess.
    expect(map({ main: './lib/index.cjs.js' }, ['lib/index.cjs.js', 'src/index.ts'])).toEqual({ '.': 'lib/index.cjs.js' });
  });

  it('W: output at another depth: two build folders, a root file, x.js from x/index.ts (TanStack, drizzle, vite)', () => {
    expect(map({ exports: { './production': './build/modern/production.js' } }, ['src/production.tsx'])).toEqual({ './production': 'src/production.tsx' });
    expect(map({ exports: { '.': './index.mjs', './api': './api.cjs' } }, ['src/index.ts', 'src/api.ts'])).toEqual({ '.': 'src/index.ts', './api': 'src/api.ts' });
    expect(map({ exports: { './module-runner': './dist/node/module-runner.js' } }, ['src/module-runner/index.ts'])).toEqual({ './module-runner': 'src/module-runner/index.ts' });
    // Fewer stripped folders win: dist/node/x.js -> node/x.ts before x.ts.
    expect(map({ exports: { './x': './dist/node/x.js' } }, ['src/node/x.ts', 'src/x.ts'])).toEqual({ './x': 'src/node/x.ts' });
    // And the other way: ar/index.mjs built from src/ar.ts (valibot i18n), never from src/index.ts.
    expect(map({ exports: { '.': './index.mjs', './ar': { import: './ar/index.mjs' } } }, ['src/index.ts', 'src/ar.ts'])).toEqual({ '.': 'src/index.ts', './ar': 'src/ar.ts' });
    // A pattern under one non-build folder: dropping `ar/` must not match the whole package.
    expect(map({ exports: { './ar/*': { import: './ar/*.mjs' } } }, ['src/index.ts', 'scripts/build.ts'])).toEqual({ './ar/*': '' });
    // dist/index.js is still src/index.ts, not src/dist.ts: a build folder isn't a module name.
    expect(map({ main: './dist/index.js' }, ['src/index.ts', 'src/dist.ts'])).toEqual({ '.': 'src/index.ts' });
  });

  it('X: a hand-written .d.ts in the repo is its own source (type-fest, vite client); a .ts beside it wins', () => {
    const exports = { '.': { types: './index.d.ts' }, './globals': { types: './source/globals/index.d.ts' } };
    expect(map({ exports }, ['index.d.ts', 'source/globals/index.d.ts'])).toEqual({ '.': 'index.d.ts', './globals': 'source/globals/index.d.ts' });
    expect(map({ types: './index.d.ts' }, ['index.ts', 'index.d.ts'])).toEqual({ '.': 'index.ts' });
  });

  it("Y: Preconstruct's entrypoints, and a bundle named after its package, map to src/ (xstate, vue)", () => {
    const xstate = {
      name: 'xstate',
      exports: { '.': { import: './dist/xstate.cjs.mjs' }, './fsm': { default: './dist/xstate-fsm.cjs.js' }, './persist': './dist/xstate-persist.cjs.js' },
      preconstruct: { entrypoints: ['./index.ts', './fsm/index.ts', './persist.ts'] },
    };
    // src/fsm.ts exists too: Preconstruct's list says which one is built.
    expect(map(xstate, ['src/index.ts', 'src/fsm.ts', 'src/fsm/index.ts', 'src/persist.ts'])).toEqual({ '.': 'src/index.ts', './fsm': 'src/fsm/index.ts', './persist': 'src/persist.ts' });
    const react = { name: '@xstate/react', main: 'dist/xstate-react.cjs.js' };
    expect(map(react, ['packages/react/src/index.ts'], 'packages/react')).toEqual({ '.': 'packages/react/src/index.ts' });
    const sfc = { name: '@vue/compiler-sfc', exports: { '.': { node: './dist/compiler-sfc.cjs.js', import: './dist/compiler-sfc.esm-browser.js' } } };
    expect(map(sfc, ['src/index.ts'])).toEqual({ '.': 'src/index.ts' });
    // Not named after the package: stays unmapped rather than guessing src/index.ts.
    expect(map({ name: 'srv', main: './build/server.cjs' }, ['src/index.ts'])).toEqual({ '.': '' });
  });

  it('Z1: a subpath never collapses onto the root index by dropping a folder that is not a build folder (date-fns tz)', () => {
    // Found by checking mappings, not counts: `./date` mapped to the package's own src/index.ts (audit A2).
    const tz = { exports: { '.': './src/index.ts', './date': './date/index.ts' } };
    expect(map(tz, ['src/index.ts'])).toEqual({ '.': 'src/index.ts', './date': '' });
    // Build folders may still be dropped, at any depth they were before.
    expect(map({ exports: { '.': './dist/index.js', './x': './dist/esm/x.js' } }, ['src/index.ts', 'src/x.ts'])).toEqual({ '.': 'src/index.ts', './x': 'src/x.ts' });
  });

  it('Z2: a target is tried under src/ with its folders kept, and a .ts target may be JS with a hand-written .d.ts (date-fns tz)', () => {
    const tz = { exports: { '.': './src/index.ts', './date': './date/index.ts', './date/mini': './date/mini.ts' } };
    const files = ['src/index.ts', 'src/date/index.js', 'src/date/index.d.ts', 'src/date/mini.js', 'src/date/mini.d.ts'];
    expect(map(tz, files)).toEqual({ '.': 'src/index.ts', './date': 'src/date/index.js', './date/mini': 'src/date/mini.js' });
    // A real .ts source still wins over a .js beside it.
    expect(map({ exports: { './a': './a/b.ts' } }, ['src/a/b.ts', 'src/a/b.js'])).toEqual({ './a': 'src/a/b.ts' });
  });

  it('Z3: a target starting with ../ is read from the folder it points into (redux-toolkit shim package.json)', () => {
    const shim = { name: '@reduxjs/toolkit-query', main: '../dist/query/cjs/index.js', types: './../dist/query/index.d.ts' };
    expect(map(shim, ['packages/toolkit/src/query/index.ts'], 'packages/toolkit/query')).toEqual({ '.': 'packages/toolkit/src/query/index.ts' });
    // Never above the repo root.
    expect(map({ types: './../../x.d.ts' }, ['x.ts'], 'a')).toEqual({ '.': '' });
  });
});

describe('packageOf', () => {
  it('picks the deepest package folder that contains the file', () => {
    const blank = { subpaths: new Map(), patterns: [], entriesFrom: 'package.json' as const, private: false, exported: [] };
    const root = { dir: '', declared: false, entries: [], ...blank };
    const zod = { dir: 'packages/zod', declared: true, entries: ['packages/zod/src/index.ts'], ...blank };
    expect(packageOf([root, zod], 'packages/zod/src/v4/core.ts')).toBe(zod);
    expect(packageOf([root, zod], 'packages/zodiac/x.ts')).toBe(root);
  });
});

describe('subpaths and resolvePackageImport (decision #39)', () => {
  const zodCode = new Set(['packages/zod/src/index.ts', 'packages/zod/src/v4/index.ts', 'packages/zod/src/mini/index.ts']);
  const zod = packageFrom(
    'packages/zod',
    JSON.stringify({
      name: 'zod',
      exports: {
        './package.json': './package.json',
        '.': { '@zod/source': './src/index.ts', types: './index.d.cts', import: './index.js' },
        './v4': { '@zod/source': './src/v4/index.ts', import: './v4/index.js' },
        './mini': { import: './dist/mini/index.js' },
        './locales/*': './src/locales/*.ts',
      },
    }),
    zodCode,
  );
  const scoped = packageFrom('packages/core', JSON.stringify({ name: '@acme/core', main: './dist/index.js' }), new Set(['packages/core/src/index.ts']));

  it('maps each subpath to the first target that is (or guesses) a source file', () => {
    expect(zod.subpaths).toEqual(
      new Map([
        ['.', 'packages/zod/src/index.ts'],
        ['./v4', 'packages/zod/src/v4/index.ts'],
        ['./mini', 'packages/zod/src/mini/index.ts'],
      ]),
    );
  });

  it('resolves the package name, subpaths and scoped names; leaves everything else alone', () => {
    const packages = [scoped, zod];
    expect(resolvePackageImport(packages, 'zod')).toBe('packages/zod/src/index.ts');
    expect(resolvePackageImport(packages, 'zod/v4')).toBe('packages/zod/src/v4/index.ts');
    expect(resolvePackageImport(packages, '@acme/core')).toBe('packages/core/src/index.ts');
    expect(resolvePackageImport(packages, 'zod/locales/en')).toBeUndefined(); // pattern subpath: not supported
    expect(resolvePackageImport(packages, 'react')).toBeUndefined(); // not in the repo
    expect(resolvePackageImport(packages, './zod')).toBeUndefined(); // relative: TypeScript's job
  });
});
