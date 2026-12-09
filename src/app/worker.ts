// The App's job worker: claims queued jobs, and for each one reads the PR through the API
// (decision #74), analyzes it in a child process (decision #75), and posts a Check Run and the
// sticky comment, unless a newer push made the result stale. Takes: its dependencies (store,
// tokens, clock...), injected so tests run it against a fake GitHub. Returns: start/stop/cancel.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitHubApi } from '../action/github.js';
import { publish, reportTitle, truncate, MAX_REPORT } from '../action/publish.js';
import { GitHubError, restClient, type RestClient } from '../github/rest.js';
import { DEFAULT_SNAPSHOT_LIMITS, SnapshotError, type SnapshotLimits } from '../github/snapshot.js';
import { code } from '../report/markdown.js';
import { formatText } from '../report/text.js';
import type { Report } from '../types.js';
import type { AppConfig } from './config.js';
import type { TokenSource } from './auth.js';
import type { Logger } from './log.js';
import { Cancelled, runAnalysis, type RunLimits } from './runner.js';
import { runSnapshot } from './snapshotRunner.js';
import type { Job, JobStore } from './store.js';

export type WorkerDeps = {
  config: Pick<AppConfig, 'apiUrl' | 'dataDir' | 'concurrency' | 'perInstallation' | 'maxAttempts' | 'timeoutMs' | 'maxHeapMb' | 'maxRssMb' | 'failOnBreaking'>;
  store: JobStore;
  tokens: TokenSource;
  log: Logger;
  fetchImpl?: typeof fetch;
  now?: () => number;
  snapshotLimits?: SnapshotLimits;
  /** Test seams. */
  pollMs?: number;
  retryDelayMs?: (attempt: number) => number;
  runLimits?: Partial<RunLimits>;
  /** The built analysis child (dist/app/analysisChild.js); tests running from src/ pass it. */
  childPath?: string;
  /** The built snapshot child (dist/app/snapshotChild.js), likewise. */
  snapshotChildPath?: string;
};

/** A lease longer than any analysis: a job whose worker died is picked up again after it. */
const LEASE_MS = 15 * 60_000;

export function createWorker(deps: WorkerDeps) {
  const { config, store, tokens, log } = deps;
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const retryDelay = deps.retryDelayMs ?? ((attempt: number) => 30_000 * 2 ** (attempt - 1));
  const running = new Map<number, AbortController>();
  let timer: NodeJS.Timeout | undefined;
  let accepting = false;
  let lastTick = 0;

  const storeDir = (job: Pick<Job, 'installationId' | 'repoId'>) => join(config.dataDir, 'stores', String(job.installationId), `${job.repoId}.git`);

  function clientFor(job: Job): RestClient {
    return restClient(config.apiUrl, () => tokens.token(job.installationId, job.repoId), fetchImpl);
  }

  /**
   * One Check Run per job, even across crashes and retries: it carries the job's id as `external_id`.
   * If the process died after GitHub created it but before the database stored its id, the next
   * attempt finds it by that id instead of creating a second one left "in progress" forever.
   */
  async function startCheckRun(client: RestClient, job: Job): Promise<number> {
    if (job.checkRunId !== null) return job.checkRunId; // a retry keeps its Check Run
    const externalId = `diffwatch-job-${job.id}`;
    if (job.attempts > 1) {
      const existing = (await client.json('GET', `/repos/${job.repo}/commits/${job.headSha}/check-runs?check_name=DiffWatch&filter=all&per_page=100`)) as { check_runs: { id: number; external_id?: string | null }[] };
      const found = existing.check_runs.find((run) => run.external_id === externalId);
      if (found !== undefined) {
        store.setCheckRun(job.id, found.id);
        return found.id;
      }
    }
    const created = (await client.json('POST', `/repos/${job.repo}/check-runs`, {
      name: 'DiffWatch',
      head_sha: job.headSha,
      external_id: externalId,
      status: 'in_progress',
      output: { title: 'Analyzing', summary: 'DiffWatch is reading this pull request.' },
    }, { idempotent: false })) as { id: number };
    store.setCheckRun(job.id, created.id);
    return created.id;
  }

  async function completeCheckRun(client: RestClient, job: Job, checkRunId: number, conclusion: string, title: string, summary: string) {
    await client.json('PATCH', `/repos/${job.repo}/check-runs/${checkRunId}`, {
      status: 'completed',
      conclusion,
      output: { title, summary: truncate(summary, MAX_REPORT) },
    });
  }

  async function process(job: Job, signal: AbortSignal): Promise<void> {
    const client = clientFor(job);
    let checkRunId: number | undefined;
    try {
      checkRunId = await startCheckRun(client, job);
      // Built in its own process (M2): a superseded, closed or uninstalled job, the deadline or the
      // memory limit kills it at once, even mid-hashing, and the server's event loop stays free.
      const limits = deps.snapshotLimits ?? DEFAULT_SNAPSHOT_LIMITS;
      const snapshot = await runSnapshot(
        { apiUrl: config.apiUrl, token: await tokens.token(job.installationId, job.repoId), repository: job.repo, base: job.baseSha, head: job.headSha, gitDir: storeDir(job), limits },
        { deadlineMs: limits.deadlineMs ?? DEFAULT_SNAPSHOT_LIMITS.deadlineMs!, maxHeapMb: config.maxHeapMb, maxRssMb: config.maxRssMb },
        signal,
        deps.snapshotChildPath,
      );
      writeFileSync(join(storeDir(job), 'last-used'), String(now()));
      if (signal.aborted) throw new Cancelled();
      const local = await runAnalysis(
        { repo: snapshot.gitDir, base: snapshot.base.local, head: snapshot.head.local, showMentions: false, showCovered: false },
        { timeoutMs: config.timeoutMs, maxHeapMb: config.maxHeapMb, maxRssMb: config.maxRssMb, ...deps.runLimits },
        signal,
        deps.childPath,
      );
      // The engine saw local commits standing for the real ones; the report names the real ones.
      const report: Report = { ...local, base: { ref: snapshot.base.real, sha: snapshot.base.real }, head: { ref: job.headSha, sha: job.headSha } };

      // Stale prevention, first check: a newer push was queued while this one ran.
      if (store.isSuperseded(job)) throw new Cancelled();
      const id = checkRunId;
      const api = {
        ...gitHubApi({ apiUrl: config.apiUrl, repository: job.repo, pullNumber: job.pr, token: () => tokens.token(job.installationId, job.repoId) }, fetchImpl),
        // The Check Run already exists (in progress): complete it instead of creating a second one.
        async createCheckRun(request: { conclusion: string; output: { title: string; summary: string } }) {
          await completeCheckRun(client, job, id, request.conclusion, request.output.title, request.output.summary);
        },
      };
      // Second check inside publish: the PR's head is read again right before the comment is written.
      const result = await publish(report, formatText(report), { headSha: job.headSha, failOnBreaking: config.failOnBreaking, readOnly: false }, api);
      store.finish(job.id, result.comment === 'stale' ? 'superseded' : 'done');
      log.info('job.done', { job: job.id, installation: job.installationId, repo: job.repo, pr: job.pr, title: reportTitle(report), comment: result.comment, warnings: result.warnings });
    } catch (error) {
      await handleFailure(client, job, checkRunId, error);
    }
  }

  // Each path completes the Check Run before the job's final state is stored: if the process dies in
  // between, the lease expires and the job is retried, instead of leaving a Check Run in progress forever.
  async function handleFailure(client: RestClient, job: Job, checkRunId: number | undefined, error: unknown): Promise<void> {
    const close = async (conclusion: string, title: string, summary: string) => {
      if (checkRunId === undefined) return;
      try {
        await completeCheckRun(client, job, checkRunId, conclusion, title, summary);
      } catch (closeError) {
        log.warn('job.checkrun-close-failed', { job: job.id, error: closeError });
      }
    };
    if (error instanceof Cancelled) {
      const current = store.get(job.id)?.state;
      if (current === 'queued') {
        // Requeued by a shutdown (L4): its Check Run stays in progress, and the next start reuses it.
        log.info('job.requeued', { job: job.id });
        return;
      }
      // Uninstalled while its snapshot ran (L5): the snapshot child has exited now, so nothing can
      // write into the store after this removal.
      if (!store.isInstallationActive(job.installationId)) rmSync(join(config.dataDir, 'stores', String(job.installationId)), { recursive: true, force: true });
      if (store.isInstallationActive(job.installationId)) await close('cancelled', 'Not analyzed: superseded', 'A newer commit was pushed, or the pull request was closed, so this commit was not analyzed to the end.');
      store.finish(job.id, current === 'cancelled' ? 'cancelled' : 'superseded');
      log.info('job.cancelled', { job: job.id });
      return;
    }
    if (error instanceof SnapshotError) {
      // Not retried: the same PR would fail the same way. Neutral, with the reason.
      // In a code span (S2): the reason can name a file from the pull request.
      await close('neutral', 'Not analyzed', `DiffWatch could not read this pull request through the GitHub API: ${code(error.message)}. Nothing was concluded about what it breaks.`);
      store.finish(job.id, 'failed', `${error.reason}: ${error.message}`);
      log.warn('job.snapshot-refused', { job: job.id, reason: error.reason, error });
      return;
    }
    const permanent = error instanceof GitHubError && !error.rateLimited && error.status < 500 && error.status !== 408;
    if (!permanent && job.attempts < config.maxAttempts) {
      const at = error instanceof GitHubError && error.retryAt !== undefined ? error.retryAt : now() + retryDelay(job.attempts);
      store.retryLater(job.id, at, describe(error));
      log.warn('job.retry', { job: job.id, attempt: job.attempts, retryAt: new Date(at).toISOString(), error });
      return;
    }
    await close('neutral', 'Not analyzed', `DiffWatch failed on this pull request (${describe(error)}). Nothing was concluded about what it breaks. Re-run the check to try again.`);
    store.finish(job.id, 'failed', describe(error));
    log.error('job.failed', { job: job.id, attempts: job.attempts, error });
  }

  function tick(): void {
    lastTick = now();
    if (!accepting) return;
    while (running.size < config.concurrency) {
      const job = store.claim(LEASE_MS, config.perInstallation);
      if (job === undefined) return;
      const controller = new AbortController();
      running.set(job.id, controller);
      const renew = setInterval(() => store.renewLease(job.id, LEASE_MS), LEASE_MS / 3);
      void process(job, controller.signal).finally(() => {
        clearInterval(renew);
        running.delete(job.id);
        if (accepting) setImmediate(tick);
      });
    }
  }

  return {
    start(): void {
      const recovered = store.recoverOrphans(config.maxAttempts);
      if (recovered.requeued + recovered.failed.length > 0) log.warn('worker.recovered', { requeued: recovered.requeued, failed: recovered.failed.length });
      // A job that died on its last attempt would leave its Check Run "in progress" forever: close it.
      for (const job of recovered.failed) {
        if (job.checkRunId === null) continue;
        completeCheckRun(clientFor(job), job, job.checkRunId, 'neutral', 'Not analyzed', 'DiffWatch stopped repeatedly on this pull request (crash, timeout or restart). Nothing was concluded about what it breaks. Re-run the check to try again.')
          .catch((error: unknown) => log.warn('job.checkrun-close-failed', { job: job.id, error }));
      }
      mkdirSync(join(config.dataDir, 'stores'), { recursive: true });
      accepting = true;
      timer = setInterval(tick, deps.pollMs ?? 1000);
      tick();
    },
    /** New work was queued: look now rather than at the next poll. */
    wake(): void {
      setImmediate(tick);
    },
    cancel(jobIds: number[]): void {
      for (const id of jobIds) running.get(id)?.abort();
    },
    /** Uninstall or repository removed: their stored snapshots are deleted. */
    /** Deletes snapshot stores not used for `maxAgeMs` and not in use now. Returns how many. */
    pruneStores(maxAgeMs: number): number {
      const root = join(config.dataDir, 'stores');
      if (!existsSync(root)) return 0;
      const inUse = new Set([...running.keys()].map((id) => store.get(id)).filter((job) => job !== undefined).map((job) => storeDir(job)));
      let removed = 0;
      for (const installation of readdirSync(root)) {
        for (const name of readdirSync(join(root, installation))) {
          const dir = join(root, installation, name);
          const stamp = join(dir, 'last-used');
          const lastUsed = existsSync(stamp) ? Number(readFileSync(stamp, 'utf8')) : 0;
          if (inUse.has(dir) || now() - lastUsed < maxAgeMs) continue;
          rmSync(dir, { recursive: true, force: true });
          removed++;
        }
      }
      return removed;
    },
    removeStores(installationId: number, repoIds?: number[]): void {
      const dirs = repoIds === undefined ? [join(config.dataDir, 'stores', String(installationId))] : repoIds.map((repoId) => storeDir({ installationId, repoId }));
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
      if (repoIds === undefined) tokens.forget(installationId); // L5: no cached token outlives the installation
    },
    /** Stops claiming; running jobs get `graceMs`, then are stopped and go back to the queue. */
    async stop(graceMs: number): Promise<void> {
      accepting = false;
      if (timer !== undefined) clearInterval(timer);
      const deadline = now() + graceMs;
      while (running.size > 0 && now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      for (const [id, controller] of running) {
        store.requeue(id, 'stopped by shutdown');
        controller.abort();
      }
      // Wait for the stopped jobs to finish handling (their child processes exit within moments of a
      // kill), so the caller can close the database without a handler still writing to it.
      const settleBy = now() + 5_000;
      while (running.size > 0 && now() < settleBy) await new Promise((resolve) => setTimeout(resolve, 20));
    },
    /** Readiness: the loop ran recently. */
    healthy(): boolean {
      return accepting && now() - lastTick < 10 * (deps.pollMs ?? 1000) + 5000;
    },
    runningCount: () => running.size,
  };
}

/** A short, secret-free description: GitHub's status and the start of its message. */
function describe(error: unknown): string {
  if (error instanceof GitHubError) return `GitHub ${error.method} answered ${error.status}`;
  if (error instanceof Error) return error.message.slice(0, 200);
  return String(error).slice(0, 200);
}

export type Worker = ReturnType<typeof createWorker>;
