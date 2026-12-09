// Pipeline stage 1: which files changed between two commits, and which lines.
// Takes: repo path, base SHA, head SHA. Returns: FileChange[] sorted by path.
// Uses `git diff` only; file contents are read separately by readAtRef.ts.
import type { FileChange, LineRange } from '../types.js';
import { categorize, isTestFile } from './categorize.js';
import { runGit } from './git.js';

// --no-ext-diff and --no-textconv: never run a diff program named in git config, whatever .gitattributes says.
// --text: a PR controls file bytes and .gitattributes. Without it, one NUL byte (or `*.ts -diff`) makes git
// print "Binary files differ" with no hunks, and every change in the file would vanish from the report.
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--text', '-M'];

export function diffCommits(
  repo: string,
  baseSha: string,
  headSha: string,
  isTest: (path: string) => boolean = isTestFile,
): FileChange[] {
  const changes = listChangedFiles(repo, baseSha, headSha, isTest).map((file) => {
    const paths = file.oldPath === undefined ? [file.path] : [file.oldPath, file.path];
    const { baseRanges, headRanges } = changedLineRanges(repo, baseSha, headSha, paths);
    return { ...file, baseRanges, headRanges };
  });
  return changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

type ChangedFileHeader = Omit<FileChange, 'baseRanges' | 'headRanges'>;

/** Parses `git diff --name-status -z`: "M\0path\0", "A\0path\0", "D\0path\0", "R087\0old\0new\0". */
function listChangedFiles(
  repo: string,
  baseSha: string,
  headSha: string,
  isTest: (path: string) => boolean,
): ChangedFileHeader[] {
  const fields = runGit(repo, ['diff', '--name-status', '-z', ...DIFF_FLAGS, baseSha, headSha]).split('\0');
  const files: ChangedFileHeader[] = [];
  let i = 0;
  while (i < fields.length && fields[i] !== '') {
    const letter = fields[i]!.charAt(0);
    if (letter === 'R') {
      const oldPath = fields[i + 1]!;
      const path = fields[i + 2]!;
      files.push({ path, oldPath, status: 'renamed', category: categorize(path, isTest) });
      i += 3;
    } else {
      const path = fields[i + 1]!;
      const status = letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified';
      files.push({ path, status, category: categorize(path, isTest) });
      i += 2;
    }
  }
  return files;
}

/** Runs a zero-context diff for one file and collects the line ranges from its hunk headers. */
function changedLineRanges(
  repo: string,
  baseSha: string,
  headSha: string,
  paths: string[],
): { baseRanges: LineRange[]; headRanges: LineRange[] } {
  // -U0: no context lines, so each hunk header describes exactly the changed lines.
  const diff = runGit(repo, ['diff', '-U0', ...DIFF_FLAGS, baseSha, headSha, '--', ...paths]);
  const baseRanges: LineRange[] = [];
  const headRanges: LineRange[] = [];
  for (const line of diff.split('\n')) {
    const hunk = parseHunkHeader(line);
    if (hunk === undefined) continue;
    if (hunk.base !== undefined) baseRanges.push(hunk.base);
    if (hunk.head !== undefined) headRanges.push(hunk.head);
  }
  return { baseRanges, headRanges };
}

/**
 * Parses "@@ -start,count +start,count @@". A missing count means 1. A count of 0 means
 * that side has no lines in this hunk (pure insertion or deletion), so it gets no range.
 */
export function parseHunkHeader(line: string): { base?: LineRange; head?: LineRange } | undefined {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
  if (match === null) return undefined;
  const toRange = (start: string, count: string | undefined): LineRange | undefined => {
    const n = count === undefined ? 1 : Number(count);
    return n === 0 ? undefined : { start: Number(start), end: Number(start) + n - 1 };
  };
  const base = toRange(match[1]!, match[2]);
  const head = toRange(match[3]!, match[4]);
  return { ...(base && { base }), ...(head && { head }) };
}
