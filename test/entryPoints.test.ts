// Unit tests for repo/entryPoints.ts: reading entry points from package.json and guessing the
// source file behind build output, plus picking the package a file belongs to.
import { describe, expect, it } from 'vitest';
import { packageFrom, packageOf } from '../src/repo/entryPoints.js';

const code = new Set(['src/index.ts', 'src/v4/index.ts', 'source/index.ts', 'packages/zod/src/index.ts', 'lib/main.js']);

describe('packageFrom', () => {
  it('maps build output back to source: dist/ -> src/, .js and .d.ts -> .ts', () => {
    const pkg = packageFrom('', JSON.stringify({ main: './dist/index.js', types: './dist/index.d.ts' }), code);
    expect(pkg).toEqual({ dir: '', declared: true, entries: ['src/index.ts'] });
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
    expect(packageFrom('', JSON.stringify({ name: 'app', private: true }), code)).toEqual({ dir: '', declared: false, entries: [] });
    expect(packageFrom('', JSON.stringify({ main: './build/server.cjs' }), code)).toEqual({ dir: '', declared: true, entries: [] });
  });

  it('skips subpath patterns and broken JSON', () => {
    expect(packageFrom('', JSON.stringify({ exports: { './*': './dist/*.js' } }), code).declared).toBe(false);
    expect(packageFrom('', '{ not json', code).declared).toBe(false);
  });
});

describe('packageOf', () => {
  it('picks the deepest package folder that contains the file', () => {
    const root = { dir: '', declared: false, entries: [] };
    const zod = { dir: 'packages/zod', declared: true, entries: ['packages/zod/src/index.ts'] };
    expect(packageOf([root, zod], 'packages/zod/src/v4/core.ts')).toBe(zod);
    expect(packageOf([root, zod], 'packages/zodiac/x.ts')).toBe(root);
  });
});
