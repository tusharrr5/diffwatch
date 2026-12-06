// Unit tests for impact/nameMatch.ts: when a test's file name points at the changed code (decision #40).
import { describe, expect, it } from 'vitest';
import { nameMatch, words } from '../src/impact/nameMatch.js';

describe('words', () => {
  it('splits camelCase, kebab-case and $-prefixed names, and drops short and generic words', () => {
    expect(words('$ZodIntersection')).toEqual(['intersection']);
    expect(words('retry-timing')).toEqual(['retry', 'timing']);
    expect(words('compile-differential')).toEqual(['compile', 'differential']);
    expect(words('isKyError')).toEqual(['error']);
    expect(words('index')).toEqual([]);
  });
});

describe('nameMatch', () => {
  it('matches the export name or the changed file name, and reports the shared word', () => {
    expect(nameMatch('packages/zod/src/v4/classic/tests/intersection.test.ts', '$ZodIntersection', 'packages/zod/src/v4/core/schemas.ts')).toBe('intersection');
    expect(nameMatch('test/math.test.ts', 'add', 'src/lib/math.ts')).toBe('math');
    expect(nameMatch('test/retry.ts', 'computeDelay', 'source/core/retry-timing.ts')).toBe('retry');
  });

  it('gives nothing when only a short or generic word is shared', () => {
    expect(nameMatch('test/main.ts', 'Ky', 'source/core/Ky.ts')).toBeUndefined();
    expect(nameMatch('packages/zod/src/v4/classic/tests/cyclic-data.test.ts', 'memoizer', 'packages/zod/src/v4/core/memoizer.ts')).toBeUndefined();
  });
});
