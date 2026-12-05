// Finds what each package publishes: the entry points named in its package.json (`exports`,
// `main`, `types`), mapped back to source files in the repo (decision #34).
// Takes: repo path, a commit SHA and the code files at that commit. Returns: one Package per package.json.
import { posix } from 'node:path';
import { listFiles, readFiles } from '../git/readAtRef.js';

export type Package = {
  /** Folder of the package.json, relative to the repo root ('' for the root). */
  dir: string;
  /** True if package.json names any entry point. A package with none (an app) publishes nothing. */
  declared: boolean;
  /** Source files the entry points map to, sorted. Empty if declared but none could be mapped. */
  entries: string[];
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
  const targets = entryTargets(packageJsonText);
  const entries = new Set<string>();
  for (const target of targets) {
    const source = toSourceFile(dir, target, code);
    if (source !== undefined) entries.add(source);
  }
  return { dir, declared: targets.length > 0, entries: [...entries].sort() };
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

/** Every relative path in `exports` (all conditions and subpaths), `main`, `types` and `typings`. */
function entryTargets(text: string): string[] {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return []; // a broken package.json is already reported as a global change
  }
  const found: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === 'string') found.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(collect);
  };
  collect(json.exports);
  for (const key of ['main', 'types', 'typings']) collect(json[key]);
  // Subpath patterns (`./*.js`) would need matching against every file: left out (decision #34).
  return found.filter((target) => target.startsWith('./') && !target.includes('*'));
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
