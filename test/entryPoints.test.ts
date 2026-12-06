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
