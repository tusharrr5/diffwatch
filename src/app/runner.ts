// Runs one analysis in a child process under limits (decision #75): V8 heap, wall time, and the
// process's resident memory, polled from the operating system. Takes: AnalyzeOptions on a local
// snapshot, limits, an abort signal. Returns: the Report, or an incomplete Report naming the limit.
// A crash or a kill ends this one analysis, never the App server.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { incompleteReport, type AnalyzeOptions } from '../analyze.js';
import { diffCommits } from '../git/diff.js';
import { resolveCommit } from '../git/readAtRef.js';
import type { LimitHit, Report } from '../types.js';

export type RunLimits = { timeoutMs: number; maxHeapMb: number; maxRssMb: number; pollMs?: number };

/** Thrown when the job was cancelled (a newer push, an uninstall): there is nothing to report. */
export class Cancelled extends Error {
  constructor() {
    super('analysis cancelled');
    this.name = 'Cancelled';
  }
}

const CHILD = fileURLToPath(new URL('./analysisChild.js', import.meta.url));
const NO_FINDINGS = 'no export was analyzed to the end: findings are missing, so this report says nothing about what breaks';

/** Resident memory of a process in MB: /proc on Linux (containers often lack `ps`), `ps` elsewhere. */
export function residentMb(pid: number): number | undefined {
  try {
    const status = `/proc/${pid}/status`;
    if (existsSync(status)) {
      const match = readFileSync(status, 'utf8').match(/^VmRSS:\s+(\d+)\s+kB/m);
      return match ? Number(match[1]) / 1024 : undefined;
    }
    const kb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim());
    return Number.isFinite(kb) && kb > 0 ? kb / 1024 : undefined;
  } catch {
    return undefined; // the process just exited
  }
}

export function runAnalysis(options: AnalyzeOptions, limits: RunLimits, signal?: AbortSignal, childPath: string = CHILD): Promise<Report> {
  const base = { ref: options.base, sha: resolveCommit(options.repo, options.base) };
  const head = { ref: options.head, sha: resolveCommit(options.repo, options.head) };
  const stopped = (hit: LimitHit) => incompleteReport(base, head, diffCommits(options.repo, base.sha, head.sha), [hit]);
  if (signal?.aborted) return Promise.reject(new Cancelled());

  return new Promise<Report>((resolve, reject) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${limits.maxHeapMb}`, childPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      // Only what git needs; no token, no App secret, no user git config.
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
      if (child.exitCode === null) child.kill('SIGKILL');
      outcome();
    };
    const timer = setTimeout(() => settle(() => resolve(stopped({
      limit: 'timeout',
      detail: `the analysis took longer than ${Math.round(limits.timeoutMs / 1000)} s and was stopped`,
      effect: NO_FINDINGS,
    }))), limits.timeoutMs);
    // The heap limit doesn't cover memory outside V8 (buffers, git output); this does (A13).
    const watchdog = setInterval(() => {
      const rss = child.pid === undefined ? undefined : residentMb(child.pid);
      if (rss !== undefined && rss > limits.maxRssMb) {
        settle(() => resolve(stopped({ limit: 'memory', detail: `the analysis process used more than ${limits.maxRssMb} MB and was stopped`, effect: NO_FINDINGS })));
      }
    }, limits.pollMs ?? 500);
    const onAbort = () => settle(() => reject(new Cancelled()));
    signal?.addEventListener('abort', onAbort);

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err = (err + chunk).slice(-4000)));
    child.on('error', (error) => settle(() => reject(error)));
    child.on('close', (code, killedBy) => settle(() => {
      if (code === 0) {
        const message = JSON.parse(out) as { report?: Report; error?: string };
        return message.report !== undefined ? resolve(message.report) : reject(new Error(message.error ?? 'no report'));
      }
      // V8 aborts with a heap message when --max-old-space-size is hit.
      if (/heap out of memory|Reached heap limit/i.test(err)) {
        return resolve(stopped({ limit: 'memory', detail: `the analysis needed more than ${limits.maxHeapMb} MB of heap and was stopped`, effect: NO_FINDINGS }));
      }
      reject(new Error(`the analysis process exited (${killedBy ?? code}) before reporting`));
    }));
    child.stdin.end(JSON.stringify(options));
  });
}
