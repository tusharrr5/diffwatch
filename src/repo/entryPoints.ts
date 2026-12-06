// Finds what each package publishes: the entry points named in its package.json (`exports`,
// `main`, `types`), mapped back to source files in the repo (decisions #34, #39).
// Takes: repo path, a commit SHA and the code files at that commit. Returns: one Package per package.json,
// with its name and which source file each import subpath (`zod`, `zod/v4`) leads to.
import { posix } from 'node:path';
import { listFiles, readFiles } from '../git/readAtRef.js';
import { loadConfig } from './config.js';
import { globToRegExp } from './glob.js';

/** Which files are tests: pattern exports (`./utils/*`) must not make a test file public. */
type IsTestFile = (path: string) => boolean;

export type Package = {
  /** Folder of the package.json, relative to the repo root ('' for the root). */
  dir: string;
  /** True if package.json names any entry point. A package with none (an app) publishes nothing. */
  declared: boolean;
  /** Source files the entry points map to, sorted. Empty if declared but none could be mapped. */
  entries: string[];
  /** The package.json `name`, if any: how other code imports it (`import … from 'zod'`). */
  name?: string;
  /**
   * Import subpath -> source file: '.' for the package name itself, './v4' for `zod/v4`.
   * Only subpaths whose target could be mapped to a source file (decision #39).
   */
  subpaths: Map<string, string>;
  /** Subpath patterns (`./utils/*`) and their targets, for imports like `hono/utils/body` (decision #43). */
  patterns: { key: string; targets: string[] }[];
  /** package.json, or `.diffwatch.yml` when it overrides them (decision #47). */
  entriesFrom: 'package.json' | '.diffwatch.yml';
  /** package.json `"private": true`: never published to npm. */
  private: boolean;
  /**
   * Every published code subpath and the source files it maps to (several for a pattern), in
   * package.json order. Empty `sources` = DiffWatch couldn't find the source: `diffwatch surface`
   * reports it as unmapped. Subpaths that only publish non-code files (`./package.json`) are left out.
   */
  exported: { subpath: string; sources: string[] }[];
};

export function loadPackages(repo: string, sha: string, codeFiles: string[], isTest: IsTestFile = () => false): Package[] {
  const manifests = listFiles(repo, sha)
    .filter((path) => (path === 'package.json' || path.endsWith('/package.json')) && !path.split('/').includes('node_modules'))
    .sort();
  const texts = readFiles(repo, sha, manifests);
  const code = new Set(codeFiles);
  const packages = manifests.map((manifest) => {
    const dir = posix.dirname(manifest) === '.' ? '' : posix.dirname(manifest);
    return packageFrom(dir, texts.get(manifest) ?? '', code, isTest);
  });
  const { entryPoints } = loadConfig(repo, sha);
  return entryPoints === undefined ? packages : withConfigEntries(packages, entryPoints, codeFiles, isTest);
}

/**
 * `.diffwatch.yml` `entryPoints` replace what every package.json says (decision #47): the files
 * they match are the only entry points, each in the package that holds it. A glob that matches
 * nothing is kept with no sources, so `diffwatch surface` shows it as unmapped.
 */
export function withConfigEntries(packages: Package[], globs: string[], codeFiles: string[], isTest: IsTestFile = () => false): Package[] {
  const result = packages.map((pkg) => ({ ...pkg, declared: false, entries: [] as string[], exported: [] as Package['exported'], entriesFrom: '.diffwatch.yml' as const }));
  if (!result.some((pkg) => pkg.dir === '')) result.unshift({ ...blankPackage(''), entriesFrom: '.diffwatch.yml' });
  for (const glob of globs) {
    const pattern = globToRegExp(glob);
    if (pattern === undefined) throw new Error(`.diffwatch.yml: unsupported glob \`${glob}\``);
    const matches = codeFiles.filter((file) => pattern.test(file) && !isTest(file) && !/\.d\.[cm]?ts$/.test(file)).sort();
    const byPackage = new Map<Package, string[]>();
    for (const file of matches) {
      const owner = packageOf(result, file)!; // the root package always exists here
      byPackage.set(owner, [...(byPackage.get(owner) ?? []), file]);
    }
    if (matches.length === 0) byPackage.set(packageOf(result, glob.split('*')[0]!) ?? result.find((pkg) => pkg.dir === '')!, []);
    for (const [pkg, files] of byPackage) {
      pkg.declared = true;
      pkg.entries = [...new Set([...pkg.entries, ...files])].sort();
      pkg.exported.push({ subpath: glob, sources: files });
    }
  }
  return result;
}

function blankPackage(dir: string): Package {
  return { dir, declared: false, entries: [], subpaths: new Map(), patterns: [], entriesFrom: 'package.json', private: false, exported: [] };
}

/** One package.json's text -> its Package. Pure, so it is unit-tested without a git repo. */
export function packageFrom(dir: string, packageJsonText: string, code: Set<string>, isTest: IsTestFile = () => false): Package {
  const json = parseJson(packageJsonText);
  const targets = entryTargets(json);
  const entries = new Set<string>();
  for (const target of targets) {
    if (target.includes('*')) {
      for (const file of patternFiles(dir, target, code, isTest)) entries.add(file);
      continue;
    }
    const source = toSourceFile(dir, target, code);
    if (source !== undefined) entries.add(source);
  }
  const subpaths = new Map<string, string>();
  const patterns: Package['patterns'] = [];
  const exported: Package['exported'] = [];
  for (const [subpath, candidates] of subpathTargets(json)) {
    if (subpath.includes('*')) {
      const targets = candidates.filter((target) => target.split('*').length === 2);
      patterns.push({ key: subpath, targets });
      if (targets.some(isCodeTarget)) {
        const sources = targets.map((target) => patternFiles(dir, target, code, isTest)).find((files) => files.length > 0) ?? [];
        exported.push({ subpath, sources });
      }
      continue;
    }
    if (candidates.some(isCodeTarget)) {
      const mapped = candidates.map((target) => toSourceFile(dir, target, code)).find((file) => file !== undefined);
      exported.push({ subpath, sources: mapped === undefined ? [] : [mapped] });
    }
    // Document order, like Node: the first condition listed (zod's `@zod/source`) wins if it maps.
    const source = candidates.map((target) => toSourceFile(dir, target, code)).find((file) => file !== undefined);
    if (source !== undefined) subpaths.set(subpath, source);
  }
  const name = typeof json.name === 'string' ? json.name : undefined;
  return {
    dir,
    declared: targets.length > 0,
    entries: [...entries].sort(),
    ...(name !== undefined ? { name } : {}),
    subpaths,
    patterns,
    entriesFrom: 'package.json',
    private: json.private === true,
    exported,
  };
}

/** A target that publishes code (`.js`, `.d.ts`, `.ts`, …), not a `.json` or `.css` file. */
function isCodeTarget(target: string): boolean {
  return /\.(?:[cm]?[jt]sx?|d\.[cm]?ts)$/.test(target);
}

/** The repo file a bare import like 'zod/v4' or '@scope/pkg/sub' leads to, if it names a package in the repo. */
export function resolvePackageImport(packages: Package[], specifier: string, code: Set<string> = new Set()): string | undefined {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return undefined;
  const parts = specifier.split('/');
  const nameParts = specifier.startsWith('@') ? 2 : 1;
  const name = parts.slice(0, nameParts).join('/');
  const rest = parts.slice(nameParts).join('/');
  // Two package.json files with one name: the first by path wins, so the answer never changes.
  const pkg = packages.find((candidate) => candidate.name === name);
  if (pkg === undefined) return undefined;
  const subpath = rest === '' ? '.' : `./${rest}`;
  return pkg.subpaths.get(subpath) ?? resolvePattern(pkg, subpath, code);
}

/** Node's rule: the pattern with the longest part before `*` wins; `*` takes whatever is left. */
function resolvePattern(pkg: Package, subpath: string, code: Set<string>): string | undefined {
  const matching = pkg.patterns
    .map(({ key, targets }) => ({ before: key.slice(0, key.indexOf('*')), after: key.slice(key.indexOf('*') + 1), targets }))
    .filter(({ before, after }) => subpath.startsWith(before) && subpath.endsWith(after) && subpath.length >= before.length + after.length)
    .sort((a, b) => b.before.length - a.before.length);
  for (const { before, after, targets } of matching) {
    const star = subpath.slice(before.length, subpath.length - after.length);
    for (const target of targets) {
      const source = toSourceFile(pkg.dir, target.replace('*', star), code);
      if (source !== undefined) return source;
    }
  }
  return undefined;
}

/** The package a file belongs to: the one whose folder is the deepest that contains it. */
export function packageOf(packages: Package[], file: string): Package | undefined {
  let best: Package | undefined;
  for (const pkg of packages) {
    const inside = pkg.dir === '' || file.startsWith(`${pkg.dir}/`);
    if (inside && (best === undefined || pkg.dir.length > best.dir.length)) best = pkg;
  }
  return best;
}

function parseJson(text: string): Record<string, unknown> {
  try {
    const json: unknown = JSON.parse(text);
    return json !== null && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
  } catch {
    return {}; // a broken package.json is already reported as a global change
  }
}

/** Every string inside a value (all conditions, nested), in document order. */
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(stringsIn);
  return [];
}

/** Relative targets only (a package name or URL isn't a file here); at most one `*`, as Node allows. */
function usable(targets: string[]): string[] {
  return targets.filter((target) => target.startsWith('./') && target.split('*').length <= 2);
}

/**
 * Every source file a pattern target can publish: `./dist/utils/*.js` -> each `src/utils/**.ts`
 * (Node's `*` matches across `/`). The part before `*` is guessed back to source like any entry
 * (decision #34); the first guess that matches any file wins. Tests and .d.ts files are left out.
 */
function patternFiles(dir: string, target: string, code: Set<string>, isTest: IsTestFile): string[] {
  const star = target.indexOf('*');
  const before = target.slice(2, star); // without './'
  const after = target.slice(star + 1);
  const rest = before.split('/').slice(1).join('/');
  const guesses = before.includes('/') ? [before, rest, `src/${rest}`, `source/${rest}`] : [before];
  const suffixes = sourceSuffixes(after);
  for (const guess of guesses) {
    const prefix = dir === '' ? guess : `${dir}/${guess}`;
    const files = [...code].filter(
      (file) =>
        file.startsWith(prefix) &&
        suffixes.some((suffix) => file.endsWith(suffix) && file.length > prefix.length + suffix.length) &&
        !/\.d\.[cm]?ts$/.test(file) &&
        !isTest(file),
    );
    if (files.length > 0) return files.sort();
  }
  return [];
}

/** The endings a source file may have for a build-output ending: `.js` -> `.js`, `.ts`, `.tsx`, `.jsx`. */
function sourceSuffixes(after: string): string[] {
  const declaration = /\.d\.([cm]?)ts$/.exec(after);
  if (declaration) return [`${after.slice(0, -declaration[0].length)}.${declaration[1]}ts`, `${after.slice(0, -declaration[0].length)}.tsx`];
  const output = /\.([cm]?)js$/.exec(after);
  if (output) {
    const stem = after.slice(0, -output[0].length);
    return [after, `${stem}.${output[1]}ts`, `${stem}.tsx`, `${stem}.jsx`];
  }
  return [after];
}

/** Every relative path in `exports` (all conditions and subpaths, patterns too), `main`, `types` and `typings`. */
function entryTargets(json: Record<string, unknown>): string[] {
  return usable([...stringsIn(json.exports), ...['main', 'types', 'typings'].flatMap((key) => stringsIn(json[key]))]);
}

/**
 * Import subpath -> its candidate targets. `exports` keys that start with '.' are subpaths;
 * an `exports` without such keys (a string, or only conditions) is the '.' subpath. With no
 * '.' in `exports`, `main`/`types`/`typings` stand for it, as they do for Node and TypeScript.
 */
function subpathTargets(json: Record<string, unknown>): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const exportsField = json.exports;
  const isSubpathMap =
    exportsField !== null && typeof exportsField === 'object' && !Array.isArray(exportsField) && Object.keys(exportsField).some((key) => key.startsWith('.'));
  if (isSubpathMap) {
    for (const [key, value] of Object.entries(exportsField as Record<string, unknown>)) {
      if (key.startsWith('.') && key.split('*').length <= 2) result.set(key, usable(stringsIn(value)));
    }
  } else if (exportsField !== undefined) {
    result.set('.', usable(stringsIn(exportsField)));
  }
  if (!result.has('.')) result.set('.', usable(['main', 'types', 'typings'].flatMap((key) => stringsIn(json[key]))));
  return result;
}

/**
 * Entry points usually name BUILD output (`./dist/index.js`). DiffWatch never builds, so it
 * guesses the source file, first match wins:
 *   1. the path itself, or with a source extension (`index.js` -> `index.ts`, `index.d.ts` -> `index.ts`)
 *   2. the same, without the first folder (`dist/lib/index.js` -> `lib/index.ts`),
 *      then under `src/` or `source/` (`dist/index.js` -> `src/index.ts`)
 */
function toSourceFile(dir: string, target: string, code: Set<string>): string | undefined {
  const relative = posix.normalize(target);
  const rest = relative.split('/').slice(1).join('/');
  const guesses = [relative];
  if (rest !== '') guesses.push(rest, `src/${rest}`, `source/${rest}`);
  for (const guess of guesses) {
    for (const candidate of withSourceExtensions(posix.join(dir, guess))) {
      if (code.has(candidate)) return candidate;
    }
  }
  return undefined;
}

function withSourceExtensions(path: string): string[] {
  const declaration = /\.d\.([cm]?)ts$/.exec(path);
  if (declaration) {
    const stem = path.slice(0, -declaration[0].length);
    return [`${stem}.${declaration[1]}ts`, `${stem}.tsx`];
  }
  const output = /\.([cm]?)js$/.exec(path);
  if (output) {
    const stem = path.slice(0, -output[0].length);
    return [path, `${stem}.${output[1]}ts`, `${stem}.tsx`, `${stem}.jsx`];
  }
  return [path];
}
