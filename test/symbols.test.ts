// Tests for stage 2: which exports a change touches, including through private helpers,
// and the comment/whitespace-blind token comparison stage 3 relies on.
import { Project } from 'ts-morph';
import { describe, expect, inject, it } from 'vitest';
import { diffCommits } from '../src/git/diff.js';
import { resolveCommit } from '../src/git/readAtRef.js';
import { getSourceFile, loadSnapshot } from '../src/repo/snapshot.js';
import { findTouchedExports } from '../src/symbols/changedExports.js';
import { codeDiffers } from '../src/symbols/tokens.js';

const repo = inject('fixtureRepo');
const base = loadSnapshot(repo, resolveCommit(repo, 'base'));

function touched(tag: string) {
  const head = loadSnapshot(repo, resolveCommit(repo, tag));
  const changes = diffCommits(repo, base.sha, head.sha).filter((c) => c.category === 'source');
  return changes.flatMap((change) =>
    findTouchedExports(change, getSourceFile(base, change.path), getSourceFile(head, change.path)).map((t) => ({
      name: `${t.file}#${t.name}`,
      inBase: t.base !== undefined,
      inHead: t.head !== undefined,
      direct: t.directlyChanged,
      helpers: t.changedHelpers,
      differs: t.base && t.head ? codeDiffers(t.base.nodes, t.head.nodes) : true,
    })),
  );
}

describe('findTouchedExports', () => {
  it('maps changed lines to the export that contains them', () => {
    expect(touched('return-type')).toEqual([
      { name: 'src/lib/math.ts#add', inBase: true, inHead: true, direct: true, helpers: [], differs: true },
    ]);
  });

  it('sees a rename as one export leaving and another arriving', () => {
    expect(touched('rename-export').map((t) => [t.name, t.inBase, t.inHead])).toEqual([
      ['src/lib/format.ts#formatCurrency', false, true],
      ['src/lib/format.ts#formatPrice', true, false],
    ]);
  });

  it('attributes a private helper change to the exports that use it', () => {
    expect(touched('internal-helper')).toEqual([
      { name: 'src/lib/math.ts#average', inBase: true, inHead: true, direct: false, helpers: ['roundTo'], differs: false },
    ]);
  });

  it('flags a comment-only edit as touched, but its code tokens are unchanged', () => {
    expect(touched('comment-only')).toEqual([
      { name: 'src/lib/math.ts#add', inBase: true, inHead: true, direct: true, helpers: [], differs: false },
    ]);
  });

  it('finds default exports', () => {
    expect(touched('plugin-change').map((t) => t.name)).toEqual(['src/plugins/greeter.ts#default']);
  });
});

describe('value uses vs type mentions (decision #35)', () => {
  // One in-memory file, compared with itself: only `usesExports` / `valueUses` matter here.
  const code = [
    'export interface Shape { size: number }',
    'export class Base {}',
    'export function area(shape: Shape): number { return shape.size; }',
    'export type Mapper = (shape: Shape) => Shape;',
    'export interface Box extends Shape {}',
    'export class Square extends Base {}',
    'export function measure(): number { return area({ size: 2 }); }',
  ].join('\n');
  const file = new Project({ useInMemoryFileSystem: true }).createSourceFile('/a.ts', code);
  const change = { path: 'a.ts', status: 'modified' as const, category: 'source' as const, baseRanges: [{ start: 1, end: 2 }], headRanges: [{ start: 1, end: 3 }] };
  const byName = new Map(findTouchedExports(change, file, file).map((t) => [t.name, t]));

  it.each([
    ['area', ['Shape'], []],
    ['Mapper', ['Shape'], []],
    ['Box', ['Shape'], []],
    ['Square', ['Base'], ['Base']],
    ['measure', ['area'], ['area']],
  ])('%s uses %j, as a value %j', (name, uses, asValue) => {
    expect(byName.get(name)?.usesExports).toEqual(uses);
    expect(byName.get(name)?.valueUses).toEqual(asValue);
  });
});
