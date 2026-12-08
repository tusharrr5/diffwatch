// Runs analyze() in a worker thread, so time and memory limits hold even inside the TypeScript
// compiler, which can't be interrupted from inside (audit finding A13, decision #61).
// Takes: AnalyzeOptions (with optional limits). Returns: the Report, or an incomplete Report that
// names the limit when the worker had to be stopped. Real errors (unknown ref, bad config) still throw.
import { Worker } from 'node:worker_threads';
import { incompleteReport, type AnalyzeOptions } from './analyze.js';
import { diffCommits } from './git/diff.js';
import { assertGitRepo, resolveCommit } from './git/readAtRef.js';
import { withDefaults } from './limits.js';
import type { LimitHit, Report } from './types.js';

export type IsolationOptions = {
  /** The built worker script. Default: analyzeWorker.js next to this file (dist/). Tests pass it. */
  workerPath?: string | URL;
};

type WorkerMessage = { report: Report } | { error: string };

export async function analyzeIsolated(options: AnalyzeOptions, isolation: IsolationOptions = {}): Promise<Report> {
  const limits = withDefaults(options.limits);
  // Resolved here too, so a stopped worker still gets a report for the right commits, and a
  // bad ref fails at once with its own message instead of starting a worker.
  assertGitRepo(options.repo);
  const base = { ref: options.base, sha: resolveCommit(options.repo, options.base) };
  const head = { ref: options.head, sha: resolveCommit(options.repo, options.head) };
  const stopped = (hit: LimitHit) => incompleteReport(base, head, diffCommits(options.repo, base.sha, head.sha), [hit]);

  return new Promise<Report>((resolve, reject) => {
    const worker = new Worker(isolation.workerPath ?? new URL('./analyzeWorker.js', import.meta.url), {
      workerData: options,
      resourceLimits: { maxOldGenerationSizeMb: limits.maxMemoryMb },
    });
    let settled = false;
    // Exactly one outcome wins; the others (a late message, the exit after terminate) are ignored.
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outcome();
      void worker.terminate();
    };
    const timer = setTimeout(() => {
      settle(() =>
        resolve(stopped({
          limit: 'timeout',
          detail: `the analysis took longer than ${Math.round(limits.timeoutMs / 1000)} s and was stopped`,
          effect: 'no export was analyzed to the end: findings are missing, so this report says nothing about what breaks',
        })),
      );
    }, limits.timeoutMs);
    worker.on('message', (message: WorkerMessage) => {
      settle(() => ('report' in message ? resolve(message.report) : reject(new Error(message.error))));
    });
    worker.on('error', (error: Error & { code?: string }) => {
      settle(() => {
        if (error.code !== 'ERR_WORKER_OUT_OF_MEMORY') return reject(error);
        resolve(stopped({
          limit: 'memory',
          detail: `the analysis needed more than ${limits.maxMemoryMb} MB of heap and was stopped`,
          effect: 'no export was analyzed to the end: findings are missing, so this report says nothing about what breaks',
        }));
      });
    });
    worker.on('exit', (code) => settle(() => reject(new Error(`the analysis worker exited with code ${code} before reporting`))));
  });
}
