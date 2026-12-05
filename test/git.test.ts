// Tests for stage 1 (the git layer): changed files and line ranges, file categories,
// and reading files at a ref without checking anything out.
import { describe, expect, inject, it } from 'vitest';
import { categorize } from '../src/git/categorize.js';
import { diffCommits, parseHunkHeader } from '../src/git/diff.js';
import { listFiles, readFiles, resolveCommit } from '../src/git/readAtRef.js';

const repo = inject('fixtureRepo');
const diffTag = (tag: string) => diffCommits(repo, resolveCommit(repo, 'base'), resolveCommit(repo, tag));

describe('parseHunkHeader', () => {
  it('reads both sides of a hunk', () => {
    expect(parseHunkHeader('@@ -8,2 +8,3 @@ export')).toEqual({ base: { start: 8, end: 9 }, head: { start: 8, end: 10 } });
  });
  it('treats a missing count as 1 and a zero count as "no lines on that side"', () => {
    expect(parseHunkHeader('@@ -5 +4,0 @@')).toEqual({ base: { start: 5, end: 5 } });
  });
  it('ignores lines that are not hunk headers', () => {
    expect(parseHunkHeader('+++ b/src/a.ts')).toBeUndefined();
  });
});

describe('categorize', () => {
  it.each([
    ['src/lib/math.ts', 'source'],
    ['test/math.test.ts', 'test'],
    ['src/__tests__/x.ts', 'test'],
    ['test/retry.ts', 'test'],
    ['packages/a/tests/helpers/server.ts', 'test'],
    ['test-d/index.test-d.ts', 'test'],
    ['src/testing.ts', 'source'],
    ['src/latest/a.ts', 'source'],
    ['package.json', 'global'],
    ['packages/a/tsconfig.build.json', 'global'],
    ['pnpm-lock.yaml', 'global'],
    ['src/styles.css', 'untraced'],
    ['data/config.json', 'untraced'],
    ['readme.md', 'docs'],
    ['docs/CHANGELOG.MD', 'docs'],
    ['NOTES.txt', 'docs'],
    ['src/pages/intro.mdx', 'untraced'],
  ])('%s is %s', (path, category) => {
    expect(categorize(path)).toBe(category);
  });
});

describe('diffCommits', () => {
  it('finds the changed lines of a modified file', () => {
    expect(diffTag('return-type')).toEqual([
      {
        path: 'src/lib/math.ts',
        status: 'modified',
        category: 'source',
        baseRanges: [{ start: 8, end: 9 }],
        headRanges: [{ start: 8, end: 9 }],
      },
    ]);
  });

  it('lists every changed file, sorted by path', () => {
    expect(diffTag('callers-updated').map((c) => c.path)).toEqual(['src/lib/format.ts', 'src/services/profile.ts']);
  });

  it('categorizes non-code and global files', () => {
    expect(diffTag('css-change')[0]?.category).toBe('untraced');
    expect(diffTag('global-config')[0]?.category).toBe('global');
  });
});

describe('readAtRef', () => {
  const base = resolveCommit(repo, 'base');

  it('reads file contents at a commit, skipping missing files', () => {
    const files = readFiles(repo, base, ['src/lib/index.ts', 'does/not/exist.ts']);
    expect([...files.keys()]).toEqual(['src/lib/index.ts']);
    expect(files.get('src/lib/index.ts')).toContain("export * from './format';");
  });

  it('reads many files in one batch with exact contents', () => {
    const paths = listFiles(repo, base);
    const files = readFiles(repo, base, paths);
    expect(files.size).toBe(paths.length);
    expect(files.get('src/styles.css')).toBe('.price {\n  color: #1a7f37;\n  font-weight: 600;\n}\n');
  });

  it('rejects unknown refs', () => {
    expect(() => resolveCommit(repo, 'no-such-tag')).toThrow();
  });
});
