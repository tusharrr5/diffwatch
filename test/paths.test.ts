// Unit tests for src/graph/paths.ts: the path ranking of decision #20.
// Added after mutation testing (docs/BENCHMARK_RESULTS.md, Q4) showed most of these rules
// were never decided by a test: the fixtures rarely have two competing paths.
import { describe, expect, it } from 'vitest';
import { distanceOf, isBetterPath, pathKey } from '../src/graph/paths.js';
import type { PathStep } from '../src/types.js';

const origin: PathStep = { file: 'a.ts', name: 'x', role: 'origin' };
const step = (file: string, role: 'barrel' | 'importer', name = 'x'): PathStep => ({ file, name, role, specifier: `./${file}` });

describe('distanceOf', () => {
  it('counts importer steps only: the origin and barrels are free', () => {
    expect(distanceOf([origin])).toBe(0);
    expect(distanceOf([origin, step('index.ts', 'barrel'), step('b.ts', 'importer')])).toBe(1);
    expect(distanceOf([origin, step('b.ts', 'importer'), step('c.ts', 'importer')])).toBe(2);
  });
});

describe('pathKey', () => {
  it('joins file#name per step with " > "', () => {
    expect(pathKey([origin, step('b.ts', 'importer', 'y')])).toBe('a.ts#x > b.ts#y');
  });
});

describe('isBetterPath', () => {
  const direct = [origin, step('b.ts', 'importer')];
  const viaBarrel = [origin, step('index.ts', 'barrel'), step('b.ts', 'importer')];

  it('any path beats no path', () => {
    expect(isBetterPath(direct, undefined)).toBe(true);
  });

  // In the next two tests the losing path has the alphabetically first key ('a-…'), so only the
  // rule under test can make the other path win.
  it('fewer importer hops wins, even with more steps', () => {
    const oneHopTwoBarrels = [origin, step('index.ts', 'barrel'), step('lib.ts', 'barrel'), step('b.ts', 'importer')];
    const twoHops = [origin, step('a-mid.ts', 'importer'), step('b.ts', 'importer')];
    expect(isBetterPath(oneHopTwoBarrels, twoHops)).toBe(true);
    expect(isBetterPath(twoHops, oneHopTwoBarrels)).toBe(false);
  });

  it('with equal hops, fewer steps wins', () => {
    const viaABarrel = [origin, step('a-index.ts', 'barrel'), step('b.ts', 'importer')];
    expect(isBetterPath(direct, viaABarrel)).toBe(true);
    expect(isBetterPath(viaABarrel, direct)).toBe(false);
    expect(isBetterPath(direct, viaBarrel)).toBe(true);
  });

  it('with equal hops and steps, the alphabetically first key wins', () => {
    const viaA = [origin, step('a-index.ts', 'barrel'), step('b.ts', 'importer')];
    const viaZ = [origin, step('z-index.ts', 'barrel'), step('b.ts', 'importer')];
    expect(isBetterPath(viaA, viaZ)).toBe(true);
    expect(isBetterPath(viaZ, viaA)).toBe(false);
  });

  it('an identical path is not better, so the first one found is kept', () => {
    expect(isBetterPath(direct, [...direct])).toBe(false);
  });
});
