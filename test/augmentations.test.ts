// Unit tests for symbols/augmentations.ts: finding `declare global` / `declare module '...'`
// blocks, telling scripts from modules, and blanking blocks without moving line numbers.
import { describe, expect, it } from 'vitest';
import { findAugmentations, isScript, withoutAugmentations } from '../src/symbols/augmentations.js';

const MODULE = [
  "import type { Registry } from './registry';",
  'declare global {',
  '  interface Window { appName: string }',
  '}',
  "declare module './registry' {",
  '  interface Registry { extra: number }',
  '}',
  'namespace Local { export const x = 1; }',
  'export const KEY = Local.x;',
].join('\n');

describe('augmentations', () => {
  it('finds top-level declare global and declare module blocks, not namespaces', () => {
    expect(findAugmentations('a.ts', MODULE)).toEqual([
      { label: 'declare global', lines: { start: 2, end: 4 } },
      { label: "declare module './registry'", lines: { start: 5, end: 7 } },
    ]);
  });

  it('blanks the blocks but keeps every line', () => {
    const stripped = withoutAugmentations('a.ts', MODULE);
    expect(stripped.split('\n')).toHaveLength(MODULE.split('\n').length);
    expect(stripped).not.toContain('declare');
    expect(stripped).toContain('export const KEY = Local.x;');
    expect(findAugmentations('a.ts', stripped)).toEqual([]);
  });

  it('a file without import/export is a script', () => {
    expect(isScript('globals.d.ts', 'declare const VERSION: string;')).toBe(true);
    expect(isScript('a.ts', MODULE)).toBe(false);
    expect(isScript('b.ts', 'export {};\ndeclare global { var X: number }')).toBe(false);
  });
});
