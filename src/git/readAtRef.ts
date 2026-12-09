// Reads the analyzed repo's files as they were at a given commit, straight from git's
// object store. Takes: repo path, a ref or SHA, file paths. Returns: SHAs, file lists, file text.
// Nothing is checked out, so the working tree of the target repo is never touched.
import { runGit, runGitWithInput } from './git.js';

/** Throws a clear error if `repo` isn't a git repository (otherwise every later step fails confusingly). */
export function assertGitRepo(repo: string): void {
  try {
    runGit(repo, ['rev-parse', '--git-dir']);
  } catch {
    throw new Error(`not a git repository: ${repo}`);
  }
}

/** Turns a branch/tag/SHA into a full commit SHA. Throws if the ref doesn't exist. */
export function resolveCommit(repo: string, ref: string): string {
  try {
    // --end-of-options stops a ref like "--output=x" from being read as a flag.
    return runGit(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]).trim();
  } catch {
    throw new Error(`unknown ref '${ref}' (not a branch, tag or commit in ${repo})`);
  }
}

/** All file paths tracked at `sha`, relative to the repo root. */
export function listFiles(repo: string, sha: string): string[] {
  return runGit(repo, ['ls-tree', '-r', '-z', '--name-only', sha])
    .split('\0')
    .filter((path) => path !== '');
}

/** Every tracked file at `sha` with its size in bytes, from one `ls-tree -l` (no file is read). */
export function listFilesWithSizes(repo: string, sha: string): { path: string; bytes: number }[] {
  // Each entry: "<mode> <type> <oid> <size>\t<path>"; size is "-" for submodules, and "BAD" for a
  // blob that isn't stored: an App snapshot keeps only what the analysis reads (decision #74).
  return runGit(repo, ['ls-tree', '-r', '-l', '-z', sha])
    .split('\0')
    .filter((entry) => entry !== '')
    .map((entry) => {
      const tab = entry.indexOf('\t');
      const size = entry.slice(0, tab).trim().split(/\s+/)[3];
      const bytes = Number(size);
      return { path: entry.slice(tab + 1), bytes: Number.isFinite(bytes) ? bytes : 0 };
    });
}

/**
 * Reads many files at `sha` with ONE git process (`cat-file --batch`) instead of one
 * `git show` per file, which would be far too slow for a repo with thousands of files.
 * Files that don't exist at `sha` are simply absent from the result.
 */
export function readFiles(repo: string, sha: string, paths: string[]): Map<string, string> {
  const result = new Map<string, string>();
  if (paths.length === 0) return result;

  const input = paths.map((path) => `${sha}:${path}\n`).join('');
  const output = runGitWithInput(repo, ['cat-file', '--batch'], input);

  // Output, per request: "<oid> <type> <size>\n<content>\n"  or  "<name> missing\n".
  let offset = 0;
  for (const path of paths) {
    const headerEnd = output.indexOf(0x0a, offset);
    const header = output.subarray(offset, headerEnd).toString('utf8');
    offset = headerEnd + 1;
    if (header.endsWith(' missing')) continue;

    const size = Number(header.split(' ')[2]);
    result.set(path, output.subarray(offset, offset + size).toString('utf8'));
    offset += size + 1; // skip the content and its trailing newline
  }
  return result;
}

/** Reads one file at `sha`, or undefined if it doesn't exist there. */
export function readFile(repo: string, sha: string, path: string): string | undefined {
  return readFiles(repo, sha, [path]).get(path);
}
