// Decides how DiffWatch treats a file, from its path alone.
// Takes: a repo-relative path. Returns: its FileCategory, and for global files, why.
// Path rules only, so the result is the same for base and head and costs nothing.
import { posix } from 'node:path';
import type { FileCategory } from '../types.js';

const CODE_EXTENSION = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
// Prose files: no code can import them in a way that changes behaviour. `.mdx` is NOT here:
// it compiles to JSX and can be imported like a component.
const DOCS_EXTENSION = /\.(md|markdown|rst|adoc|txt)$/i;
/** Folders whose code files are tests, wherever they appear (`test/`, `packages/a/tests/`, ...). */
const TEST_FOLDERS = new Set(['test', 'tests', '__tests__', 'spec', 'test-d']);
/** Same name as CONFIG_FILE in src/repo/config.ts; repeated here to keep this module free of imports. */
const DIFFWATCH_CONFIG = '.diffwatch.yml';
const LOCKFILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'npm-shrinkwrap.json']);

export function isCodeFile(path: string): boolean {
  return CODE_EXTENSION.test(path);
}

/**
 * Path rules only: `*.test.ts` / `*.spec.ts`, or any code file inside a test folder.
 * The runner's own config patterns are added on top in src/repo/testFiles.ts (decision #26).
 */
export function isTestFile(path: string): boolean {
  if (!isCodeFile(path)) return false;
  const folders = path.split('/').slice(0, -1);
  return TEST_FILE.test(path) || folders.some((folder) => TEST_FOLDERS.has(folder));
}

/** README, changelogs, guides: changing them can't change what the code does (decision #25). */
export function isDocsFile(path: string): boolean {
  return DOCS_EXTENSION.test(path);
}

/** Why a global file affects the whole repo, or undefined if the file isn't global. */
export function globalImpactReason(path: string): string | undefined {
  const name = posix.basename(path);
  if (name === 'package.json') return 'package manifest changed: can affect how every file is resolved, built or run';
  if (LOCKFILES.has(name)) return 'lockfile changed: installed dependency versions may differ';
  if (/^tsconfig.*\.json$/.test(name)) return 'TypeScript config changed: can affect how every file is compiled or resolved';
  // Only the root file is read (decision #47), and always from the base commit, so a PR can't
  // change the settings it is analyzed with. Its effect starts with the next PR (decision #60).
  if (path === DIFFWATCH_CONFIG) {
    return "DiffWatch config changed: decides which exports are public for every later PR; this PR is analyzed with the base commit's config";
  }
  return undefined;
}

/** `isTest` defaults to the path rules; analyze.ts passes one that also knows the runner config. */
export function categorize(path: string, isTest: (path: string) => boolean = isTestFile): FileCategory {
  if (globalImpactReason(path) !== undefined) return 'global';
  if (isCodeFile(path) && isTest(path)) return 'test';
  if (isCodeFile(path)) return 'source';
  if (isDocsFile(path)) return 'docs';
  return 'untraced';
}
