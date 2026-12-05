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
const LOCKFILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'npm-shrinkwrap.json']);

export function isCodeFile(path: string): boolean {
  return CODE_EXTENSION.test(path);
}

/** `*.test.ts` / `*.spec.ts`, or any code file inside a `__tests__` folder. */
export function isTestFile(path: string): boolean {
  return isCodeFile(path) && (TEST_FILE.test(path) || path.split('/').includes('__tests__'));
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
  return undefined;
}

export function categorize(path: string): FileCategory {
  if (globalImpactReason(path) !== undefined) return 'global';
  if (isTestFile(path)) return 'test';
  if (isCodeFile(path)) return 'source';
  if (isDocsFile(path)) return 'docs';
  return 'untraced';
}
