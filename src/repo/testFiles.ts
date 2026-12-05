// Decides which files are tests: path rules, plus the patterns in the repo's test-runner config.
// Takes: repo path and a commit SHA. Returns: an `isTest(path)` function for that commit.
// Config files are parsed as text (JSON, or a TS syntax tree) and never run: DiffWatch only reads the analyzed repo.
import { posix } from 'node:path';
import { ts } from 'ts-morph';
import { isTestFile } from '../git/categorize.js';
import { listFiles, readFiles } from '../git/readAtRef.js';
import { globToRegExp } from './glob.js';

export type IsTest = (path: string) => boolean;

/** Only root configs are read, like tsconfig.json (decision #17). */
const CONFIG_FILE = /^(vitest|vite|jest|ava)\.config\.(ts|mts|cts|js|mjs|cjs)$/;

export function loadTestMatcher(repo: string, sha: string): IsTest {
  const configs = listFiles(repo, sha).filter((path) => path === 'package.json' || CONFIG_FILE.test(path));
  const texts = readFiles(repo, sha, configs);
  const patterns = configs.flatMap((path) => patternsFrom(path, texts.get(path) ?? ''));
  return testMatcher(patterns);
}

/** Path rules always apply; config patterns add to them (they never remove a test). */
export function testMatcher(globs: string[]): IsTest {
  const regexps = globs.map(normalizeGlob).map(globToRegExp).filter((r): r is RegExp => r !== undefined);
  return (path) => isTestFile(path) || regexps.some((regexp) => regexp.test(path));
}

/** Test globs written in one config file. Negated patterns (`!x`) are skipped: we only add tests. */
export function patternsFrom(path: string, text: string): string[] {
  const found = path === 'package.json' ? packageJsonPatterns(text) : configFilePatterns(path, text);
  return found.filter((glob) => !glob.startsWith('!'));
}

/** jest: `<rootDir>/test/**` -> `test/**`. Any runner: `./test/**` -> `test/**`. */
function normalizeGlob(glob: string): string {
  return posix.normalize(glob.replace(/^<rootDir>\//, '')).replace(/^\.\//, '');
}

/** `"jest": { "testMatch": [...] }` and `"ava": { "files": [...] }`. */
function packageJsonPatterns(text: string): string[] {
  let json: { jest?: { testMatch?: unknown }; ava?: { files?: unknown } };
  try {
    json = JSON.parse(text) as typeof json;
  } catch {
    return []; // a broken package.json is already reported as a global change
  }
  return [...stringsIn(json.jest?.testMatch), ...stringsIn(json.ava?.files)];
}

function stringsIn(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/**
 * Finds the array literals that hold test globs in a JS/TS config:
 *   vitest/vite: `test: { include: [...] }`    jest: `testMatch: [...]`    ava: `files: [...]`
 * Only plain string literals are read; anything computed is ignored.
 */
function configFilePatterns(path: string, text: string): string[] {
  // `true` = set parent links: enclosingPropertyName() walks up the tree.
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const isAva = path.startsWith('ava.');
  const patterns: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isArrayLiteralExpression(node.initializer)) {
      const name = propertyName(node);
      const parentName = enclosingPropertyName(node);
      const holdsTests = (name === 'include' && parentName === 'test') || name === 'testMatch' || (isAva && name === 'files');
      if (holdsTests) {
        for (const element of node.initializer.elements) {
          if (ts.isStringLiteralLike(element)) patterns.push(element.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return patterns;
}

function propertyName(node: ts.PropertyAssignment): string | undefined {
  return ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : undefined;
}

/** For `test: { include: [...] }`, the name of the property that holds `include`'s object: 'test'. */
function enclosingPropertyName(node: ts.PropertyAssignment): string | undefined {
  const object = node.parent;
  const holder = object.parent;
  return holder !== undefined && ts.isPropertyAssignment(holder) ? propertyName(holder) : undefined;
}
