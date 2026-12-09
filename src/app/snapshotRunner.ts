// Builds one API snapshot in a child process (security review M2), under a hard deadline, a V8 heap
// limit and a resident-memory limit, with cancellation. Takes: the request (with the token), limits,
// an abort signal. Returns: the ApiSnapshot, or throws SnapshotError, GitHubError or Cancelled as an
// in-process build would. A kill can come mid-computation, so the server's event loop is never blocked.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GitHubError } from '../github/rest.js';
import { SnapshotError, type ApiSnapshot, type SnapshotLimits } from '../github/snapshot.js';
import { Cancelled, residentMb } from './runner.js';

export type SnapshotRequest = {
  apiUrl: string;
  /** The installation token, scoped to this one repository. Sent on stdin, never in argv or env. */
  token: string;
  repository: string;
  base: string;
  head: string;
  gitDir: string;
  limits?: SnapshotLimits;
};

export type SnapshotRunLimits = { deadlineMs: number; maxHeapMb: number; maxRssMb: number; pollMs?: number };

type ChildError =
  | { kind: 'snapshot'; message: string; reason: SnapshotError['reason'] }
  | { kind: 'github'; method: string; path: string; status: number; body: string; rateLimited: boolean; retryAt?: number }
  | { kind: 'other'; message: string };

const CHILD = fileURLToPath(new URL('./snapshotChild.js', import.meta.url));

export function runSnapshot(request: SnapshotRequest, limits: SnapshotRunLimits, signal?: AbortSignal, childPath: string = CHILD): Promise<ApiSnapshot> {
  if (signal?.aborted) return Promise.reject(new Cancelled());
  return new Promise<ApiSnapshot>((resolve, reject) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${limits.maxHeapMb}`, childPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      // Its own process group, so a kill also reaches the git processes it starts (L5).
      detached: true,
      // Only what git and fetch need: no App secret, no private key, no user git config.
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
    });
    let out = '';
    let err = '';
    let settled = false;
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      signal?.removeEventListener('abort', onAbort);
      const finish = () => {
        removeTempObjects(request.gitDir, child.pid);
        outcome();
      };
      // After a kill, wait for the exit: only then can nothing more be written to the store (L5).
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        child.once('exit', finish);
        killGroup(child.pid);
      } else finish();
    };
    // The hard deadline: it holds during tar parsing and hashing, not only between requests.
    const timer = setTimeout(() => settle(() => reject(new SnapshotError(`reading the pull request took longer than ${Math.round(limits.deadlineMs / 1000)} s`, 'timeout'))), limits.deadlineMs);
    // Buffers (tarballs, unpacked files) live outside the V8 heap: resident memory catches them.
    const watchdog = setInterval(() => {
      const rss = child.pid === undefined ? undefined : residentMb(child.pid);
      if (rss !== undefined && rss > limits.maxRssMb) {
        settle(() => reject(new SnapshotError(`reading the pull request needed more than ${limits.maxRssMb} MB of memory`, 'too-large')));
      }
    }, limits.pollMs ?? 500);
    const onAbort = () => settle(() => reject(new Cancelled()));
    signal?.addEventListener('abort', onAbort);

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err = (err + chunk).slice(-4000)));
    child.on('error', (error) => settle(() => reject(error)));
    child.on('close', (code, killedBy) => settle(() => {
      if (code === 0 && out !== '') {
        const message = JSON.parse(out) as { snapshot?: ApiSnapshot; error?: ChildError };
        if (message.snapshot !== undefined) return resolve(message.snapshot);
        return reject(rebuildError(message.error ?? { kind: 'other', message: 'no snapshot' }));
      }
      if (/heap out of memory|Reached heap limit/i.test(err)) {
        return reject(new SnapshotError(`reading the pull request needed more than ${limits.maxHeapMb} MB of heap`, 'too-large'));
      }
      reject(new Error(`the snapshot process exited (${killedBy ?? code}) before reporting`));
    }));
    child.stdin.end(JSON.stringify(request));
  });
}

/** SIGKILL to the child and everything it started; the child alone if the group is already gone. */
function killGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already exited
    }
  }
}

function rebuildError(error: ChildError): Error {
  if (error.kind === 'snapshot') return new SnapshotError(error.message, error.reason);
  if (error.kind === 'github') return new GitHubError(error.method, error.path, error.status, error.body, error.rateLimited, error.retryAt);
  return new Error(error.message);
}

/** A killed child may leave `<object>.tmp-<pid>` files (write-then-rename); they are removed here. */
function removeTempObjects(gitDir: string, pid: number | undefined): void {
  const objects = join(gitDir, 'objects');
  if (pid === undefined || !existsSync(objects)) return;
  const suffix = `.tmp-${pid}`;
  for (const folder of readdirSync(objects)) {
    if (!/^[0-9a-f]{2}$/.test(folder)) continue;
    for (const file of readdirSync(join(objects, folder))) {
      if (file.endsWith(suffix)) rmSync(join(objects, folder, file), { force: true });
    }
  }
}
