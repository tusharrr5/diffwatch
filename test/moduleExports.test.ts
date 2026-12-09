// Unit tests for symbols/moduleExports.ts: exports DiffWatch does not compare (CommonJS assignments
// and `export =`) are found, so a change to such a file is reported as a blind spot (decision #73).
import { describe, expect, it } from 'vitest';
import { uncomparedExportForms } from '../src/symbols/moduleExports.js';

const forms = (path: string, text: string) => uncomparedExportForms(path, text).map((f) => [f.label, f.line]);

describe('uncomparedExportForms', () => {
  it.each([
    ['module.exports = ...', 'a.js', 'function f() {}\nmodule.exports = { f };', [['module.exports', 2]]],
    ['module.exports.x = ...', 'a.js', 'module.exports.x = 1;', [['module.exports', 1]]],
    ['exports.x = ...', 'a.cjs', 'exports.x = 1;\nexports.y = 2;', [['module.exports', 1]]],
    ['export = value', 'a.ts', 'const v = 1;\nexport = v;', [['export =', 2]]],
  ])('%s', (_, path, text, expected) => {
    expect(forms(path, text)).toEqual(expected);
  });

  it.each([
    ['ES exports', 'a.ts', 'export const x = 1;'],
    ['a local variable named exports', 'a.ts', 'const exports = {};\nexports.x = 1;'],
    ['module.exports read, not assigned', 'a.js', 'console.log(module.exports.x);'],
    ['inside a function: not a module-level export', 'a.js', 'function f() { exports.x = 1; }'],
  ])('none for %s', (_, path, text) => {
    expect(forms(path, text)).toEqual([]);
  });
});

describe('the text report with only blind spots (decision #73)', () => {
  it('does not say plainly that nothing changed', async () => {
    const { formatText } = await import('../src/report/text.js');
    const report = {
      schemaVersion: 1 as const,
      base: { ref: 'a', sha: 'a'.repeat(40) },
      head: { ref: 'b', sha: 'b'.repeat(40) },
      findings: [],
      globalImpact: [],
      untraced: [{ file: 'a.js', line: 2, reason: 'exports through `module.exports`' }],
      dynamicImports: [],
      summary: { breaking: 0, possiblyBreaking: 0, nonBreaking: 0, filesChanged: 1 },
    };
    const text = formatText(report as never);
    expect(text).toContain('No exported contract changed in what DiffWatch compares; see the blind spots below.');
    expect(text).not.toMatch(/^No exported contract changed\.$/m);
  });
});
