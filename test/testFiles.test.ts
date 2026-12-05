// Tests for test-file detection: the glob matcher, and reading test globs from runner configs
// as text (vitest, jest, ava, package.json) without ever running them.
import { describe, expect, it } from 'vitest';
import { globToRegExp } from '../src/repo/glob.js';
import { patternsFrom, testMatcher } from '../src/repo/testFiles.js';

describe('globToRegExp', () => {
  it.each([
    ['checks/**/*.check.ts', 'checks/report.check.ts', true],
    ['checks/**/*.check.ts', 'checks/a/b/report.check.ts', true],
    ['checks/**/*.check.ts', 'src/checks/report.check.ts', false],
    ['**/*.e2e.{ts,js}', 'src/a.e2e.js', true],
    ['**/*.e2e.{ts,js}', 'src/a.e2e.tsx', false],
    ['test/*.ts', 'test/a/b.ts', false],
    ['test/?.ts', 'test/a.ts', true],
    ['test/[ab].ts', 'test/c.ts', false],
    ['src/a.ts', 'src/aXts', false],
  ])('%s on %s is %s', (glob, path, matches) => {
    expect(globToRegExp(glob)!.test(path)).toBe(matches);
  });

  it('refuses extglobs and unbalanced braces instead of guessing', () => {
    expect(globToRegExp('**/?(*.)+(spec|test).ts')).toBeUndefined();
    expect(globToRegExp('src/{a,b.ts')).toBeUndefined();
  });
});

describe('patternsFrom', () => {
  it('reads vitest `test.include`, but not other `include` lists', () => {
    const text = `export default defineConfig({ build: { include: ['x/**'] }, test: { include: ['a/**/*.ts', '!b/**'] } });`;
    expect(patternsFrom('vitest.config.ts', text)).toEqual(['a/**/*.ts']);
  });

  it('reads jest `testMatch` and ava `files`', () => {
    expect(patternsFrom('jest.config.js', `module.exports = { testMatch: ['<rootDir>/e2e/**/*.ts'] };`)).toEqual(['<rootDir>/e2e/**/*.ts']);
    expect(patternsFrom('ava.config.js', `export default { files: ['it/**/*'] };`)).toEqual(['it/**/*']);
  });

  it('reads package.json `jest.testMatch` and `ava.files`, and survives broken JSON', () => {
    expect(patternsFrom('package.json', '{"jest":{"testMatch":["e2e/**"]},"ava":{"files":["it/*.ts"]}}')).toEqual(['e2e/**', 'it/*.ts']);
    expect(patternsFrom('package.json', '{ not json')).toEqual([]);
  });

  it('ignores globs that are computed rather than written', () => {
    expect(patternsFrom('vitest.config.ts', 'const dir = "x"; export default { test: { include: [`${dir}/**`] } };')).toEqual([]);
  });
});

describe('testMatcher', () => {
  const isTest = testMatcher(['<rootDir>/e2e/**/*.ts', './checks/*.check.ts']);

  it('adds config patterns on top of the path rules', () => {
    expect(isTest('e2e/login.ts')).toBe(true);
    expect(isTest('checks/a.check.ts')).toBe(true);
    expect(isTest('test/retry.ts')).toBe(true); // folder rule
    expect(isTest('src/a.test.ts')).toBe(true); // suffix rule
    expect(isTest('src/retry.ts')).toBe(false);
  });
});
