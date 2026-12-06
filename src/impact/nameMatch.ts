// Pipeline stage 5 helper: does a test's file name point at the changed code? (decision #40)
// Takes: a test file path, the changed export's name and file. Returns: the shared word
// (e.g. "intersection" for `intersection.test.ts` and `$ZodIntersection`), or undefined.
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
