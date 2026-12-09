// Runs read-only git commands against the analyzed repo.
// Takes: the repo path and git arguments. Returns: git's stdout.
// DiffWatch never checks out, commits or runs anything in the target repo.
import { execFileSync } from 'node:child_process';

// Large repos can produce big outputs (e.g. reading every file at a ref in one batch).
const MAX_OUTPUT_BYTES = 1024 * 1024 * 1024;

// quotepath=off: print non-ASCII file names as-is instead of octal escapes.
// --literal-pathspecs: a file name after `--` means that file only, so a file named `[ab].ts` or `*`
// (a PR chooses its file names) can't match other files.
const BASE_ARGS = ['--literal-pathspecs', '-c', 'core.quotepath=off'];

/** Runs `git -C <repo> ...args` and returns stdout as text. Throws (with git's message) on failure. */
export function runGit(repo: string, args: string[]): string {
  return execFileSync('git', ['-C', repo, ...BASE_ARGS, ...args], {
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Like runGit, but feeds `input` on stdin and returns raw bytes (needed for `cat-file --batch`). */
export function runGitWithInput(repo: string, args: string[], input: string): Buffer {
  return execFileSync('git', ['-C', repo, ...BASE_ARGS, ...args], {
    input,
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}
