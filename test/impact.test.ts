// Tests for stage 5: test files reached through the graph (nearest first, barrels not counted)
// and the "updated in this PR" check for consumers.
import { describe, expect, inject, it } from 'vitest';
import { isTestFile } from '../src/git/categorize.js';
import { diffCommits } from '../src/git/diff.js';
import { resolveCommit } from '../src/git/readAtRef.js';
import { buildGraph } from '../src/graph/buildGraph.js';
import { findDirectImporters } from '../src/graph/consumers.js';
import { consumerStatus } from '../src/impact/status.js';
import { findTests } from '../src/impact/tests.js';
import { getSourceFile, loadSnapshot } from '../src/repo/snapshot.js';

const repo = inject('fixtureRepo');
const base = loadSnapshot(repo, resolveCommit(repo, 'base'));
const graph = buildGraph(base);
const testsFor = (file: string, name: string) =>
  findTests(graph, findDirectImporters(graph, file, name), isTestFile).map((t) => `${t.distance} ${t.file}`);

describe('findTests', () => {
  it('lists the direct test first, then the one through cart.ts', () => {
    expect(testsFor('src/lib/math.ts', 'add')).toEqual(['1 test/math.test.ts', '2 test/cart.test.ts']);
  });

  it('does not count the barrel as a hop', () => {
    expect(testsFor('src/lib/format.ts', 'User')).toEqual(['1 test/format.test.ts', '2 test/profile.test.ts']);
  });

  it('records what each file takes from the previous one', () => {
    const [cartTest] = findTests(graph, findDirectImporters(graph, 'src/lib/math.ts', 'add'), isTestFile).filter((t) => t.distance === 2);
    expect(cartTest?.path.at(-1)).toEqual({
      file: 'test/cart.test.ts', name: 'cartTotal', role: 'importer', specifier: '../src/services/cart',
    });
  });

  it('finds no tests for an export nobody imports', () => {
    expect(testsFor('src/plugins/greeter.ts', 'default')).toEqual([]);
  });
});

describe('consumerStatus', () => {
  const profileReach = () => findDirectImporters(graph, 'src/lib/format.ts', 'formatPrice')[0]!;
  const changeIn = (tag: string, path: string) =>
    diffCommits(repo, base.sha, resolveCommit(repo, tag)).find((c) => c.path === path);

  it('is updated-in-pr when the PR changed the import and call site', () => {
    const change = changeIn('callers-updated', 'src/services/profile.ts');
    expect(consumerStatus(profileReach(), change, getSourceFile(base, 'src/services/profile.ts'))).toBe('updated-in-pr');
  });

  it('is needs-review when the PR did not touch the consumer', () => {
    expect(consumerStatus(profileReach(), undefined, getSourceFile(base, 'src/services/profile.ts'))).toBe('needs-review');
  });

  it('is needs-review when the PR touched the file but not where it uses the export', () => {
    const unrelated = { path: 'src/services/profile.ts', status: 'modified' as const, category: 'source' as const,
      baseRanges: [{ start: 1, end: 1 }], headRanges: [{ start: 1, end: 1 }] }; // only the comment line
    expect(consumerStatus(profileReach(), unrelated, getSourceFile(base, 'src/services/profile.ts'))).toBe('needs-review');
  });
});
