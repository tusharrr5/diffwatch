// Finds what each package publishes: the entry points named in its package.json (`exports`,
// `main`, `types`), mapped back to source files in the repo (decisions #34, #39).
// Takes: repo path, a commit SHA and the code files at that commit. Returns: one Package per package.json,
// with its name and which source file each import subpath (`zod`, `zod/v4`) leads to.
import { posix } from 'node:path';
import { listFiles, readFiles } from '../git/readAtRef.js';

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
};

export function loadPackages(repo: string, sha: string, codeFiles: string[]): Package[] {
  const manifests = listFiles(repo, sha)
    .filter((path) => (path === 'package.json' || path.endsWith('/package.json')) && !path.split('/').includes('node_modules'))
    .sort();
  const texts = readFiles(repo, sha, manifests);
  const code = new Set(codeFiles);
  return manifests.map((manifest) => {
    const dir = posix.dirname(manifest) === '.' ? '' : posix.dirname(manifest);
    return packageFrom(dir, texts.get(manifest) ?? '', code);
  });
}

/** One package.json's text -> its Package. Pure, so it is unit-tested without a git repo. */
export function packageFrom(dir: string, packageJsonText: string, code: Set<string>): Package {
  const json = parseJson(packageJsonText);
  const targets = entryTargets(json);
  const entries = new Set<string>();
  for (const target of targets) {
    const source = toSourceFile(dir, target, code);
    if (source !== undefined) entries.add(source);
  }
  const subpaths = new Map<string, string>();
  for (const [subpath, candidates] of subpathTargets(json)) {
    // Document order, like Node: the first condition listed (zod's `@zod/source`) wins if it maps.
    const source = candidates.map((target) => toSourceFile(dir, target, code)).find((file) => file !== undefined);
    if (source !== undefined) subpaths.set(subpath, source);
  }
  const name = typeof json.name === 'string' ? json.name : undefined;
  return { dir, declared: targets.length > 0, entries: [...entries].sort(), ...(name !== undefined ? { name } : {}), subpaths };
}

/** The repo file a bare import like 'zod/v4' or '@scope/pkg/sub' leads to, if it names a package in the repo. */
export function resolvePackageImport(packages: Package[], specifier: string): string | undefined {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return undefined;
  const parts = specifier.split('/');
  const nameParts = specifier.startsWith('@') ? 2 : 1;
  const name = parts.slice(0, nameParts).join('/');
  const rest = parts.slice(nameParts).join('/');
  // Two package.json files with one name: the first by path wins, so the answer never changes.
  const pkg = packages.find((candidate) => candidate.name === name);
  return pkg?.subpaths.get(rest === '' ? '.' : `./${rest}`);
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

/** Subpath patterns (`./*.js`) would need matching against every file: left out (decision #34). */
function usable(targets: string[]): string[] {
  return targets.filter((target) => target.startsWith('./') && !target.includes('*'));
}

/** Every relative path in `exports` (all conditions and subpaths), `main`, `types` and `typings`. */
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
      if (key.startsWith('.') && !key.includes('*')) result.set(key, usable(stringsIn(value)));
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
