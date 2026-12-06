// Unit tests for repo/config.ts and the entry-point override: `.diffwatch.yml` (decision #47).
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/repo/config.js';
import { packageFrom, withConfigEntries } from '../src/repo/entryPoints.js';

describe('parseConfig', () => {
  it('reads entryPoints, and treats an empty file as no settings', () => {
    expect(parseConfig('entryPoints:\n  - src/index.ts\n  - "src/plugins/*.ts"  # comment\n')).toEqual({ entryPoints: ['src/index.ts', 'src/plugins/*.ts'] });
    expect(parseConfig('entryPoints: [src/a.ts, src/b.ts]')).toEqual({ entryPoints: ['src/a.ts', 'src/b.ts'] });
    expect(parseConfig('# nothing yet\n')).toEqual({});
  });

  it('rejects what it would otherwise silently ignore', () => {
    expect(() => parseConfig('entryPoints: src/index.ts')).toThrow('`entryPoints` must be a list of paths or globs');
    expect(() => parseConfig('entrypoints:\n  - src/index.ts')).toThrow('unknown setting `entrypoints`');
    expect(() => parseConfig('- a\n- b')).toThrow('must be a mapping');
    expect(() => parseConfig('entryPoints: [unclosed')).toThrow('is not valid YAML');
  });
});

describe('withConfigEntries', () => {
  const code = ['packages/a/src/index.ts', 'packages/a/src/index.test.ts', 'packages/b/src/main.ts', 'src/tool.ts'];
  const packages = [
    packageFrom('packages/a', JSON.stringify({ name: 'a', main: './dist/index.js' }), new Set(code)),
    packageFrom('packages/b', JSON.stringify({ name: 'b' }), new Set(code)),
  ];
  const isTest = (file: string) => file.includes('.test.');

  it('replaces every package.json entry, assigns each file to its package, and keeps unmatched globs', () => {
    const result = withConfigEntries(packages, ['packages/*/src/*.ts', 'lib/*.ts'], code, isTest);
    const byDir = new Map(result.map((pkg) => [pkg.dir, pkg]));
    expect(byDir.get('packages/a')).toMatchObject({ declared: true, entries: ['packages/a/src/index.ts'], entriesFrom: '.diffwatch.yml' });
    expect(byDir.get('packages/b')).toMatchObject({ declared: true, entries: ['packages/b/src/main.ts'] });
    // no root package.json: a root package is made to hold the glob that matched nothing
    expect(byDir.get('')).toMatchObject({ declared: true, entries: [], exported: [{ subpath: 'lib/*.ts', sources: [] }] });
  });

  it('rejects a glob it cannot read', () => {
    expect(() => withConfigEntries(packages, ['src/+(a|b).ts'], code)).toThrow('unsupported glob');
  });
});
