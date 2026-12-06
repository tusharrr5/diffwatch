// Pipeline stage 5 helpers: does a test's file name or place point at the changed code?
// Takes: a test file path, the changed export's name and file. Returns: the shared word
// (e.g. "intersection" for `intersection.test.ts` and `$ZodIntersection`, decision #40), or
// whether the test sits next to the changed file (decision #45).
import { posix } from 'node:path';

/**
 * Words too generic to mean "this test is about that code". Words under 4 letters are dropped
 * too (`zod`, `ky`, `api`), since they appear in most file names of their repo.
 */
const STOP_WORDS = new Set(['test', 'tests', 'spec', 'specs', 'index', 'util', 'utils', 'type', 'types', 'core', 'main', 'source', 'check', 'checks', 'helpers']);

export function nameMatch(testFile: string, exportName: string, exportFile: string): string | undefined {
  const subject = new Set([...words(exportName), ...words(stem(exportFile))]);
  // The test's own word order decides which word is reported, so the answer never changes.
  return words(stem(testFile)).find((word) => subject.has(word));
}

/** Folders that hold a file's own tests when they aren't right beside it. */
const TEST_FOLDERS = new Set(['test', 'tests', '__tests__']);

/**
 * The changed file's own test by convention: `sse.test.tsx` for `sse.ts`, `index.test.ts` for
 * `index.ts`. Same name up to the first dot, in the same folder or a test folder directly inside
 * it. A whole folder of tests next to the file is not enough: zod's `core/tests/` holds 13.
 */
export function isColocated(testFile: string, exportFile: string): boolean {
  if (stem(testFile) !== stem(exportFile)) return false;
  const folder = posix.dirname(exportFile);
  const testFolder = posix.dirname(testFile);
  return testFolder === folder || (posix.dirname(testFolder) === folder && TEST_FOLDERS.has(posix.basename(testFolder)));
}

/** `$ZodIntersection` -> ["intersection"], `retry-timing` -> ["retry", "timing"]. */
export function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 4 && !STOP_WORDS.has(word));
}

/** The file name up to its first dot: `intersection.test.ts` -> `intersection`. */
function stem(path: string): string {
  return posix.basename(path).split('.')[0]!;
}
