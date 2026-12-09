// The App's persistent state in SQLite (Node's built-in `node:sqlite`, decision #75): webhook
// deliveries seen, installations, and analysis jobs. Takes: a database file (or ':memory:').
// Returns: a JobStore. Every state change is one statement or one transaction, so a crash leaves
// each job in a state the next start can recover from (expired leases go back to the queue).
import { createRequire } from 'node:module';
import type { DatabaseSync as Database } from 'node:sqlite';

export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'superseded' | 'cancelled';

export type Job = {
  id: number;
  installationId: number;
  repoId: number;
  /** "owner/name", as GitHub sent it when the job was queued. */
  repo: string;
  pr: number;
  baseSha: string;
  headSha: string;
  /** What asked for it: a PR event, or a manual re-run (which may repeat a done job). */
  trigger: 'pull_request' | 'rerun';
  state: JobState;
  attempts: number;
  runAfter: number;
  leaseUntil: number | null;
  checkRunId: number | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
};

export type NewJob = Pick<Job, 'installationId' | 'repoId' | 'repo' | 'pr' | 'baseSha' | 'headSha' | 'trigger'>;

/**
 * Each migration runs once, in order, inside a transaction; the version reached is stored.
 * Never edit a released migration: add a new one.
 */
const MIGRATIONS: string[] = [
  `CREATE TABLE deliveries (id TEXT PRIMARY KEY, received_at INTEGER NOT NULL);
   CREATE TABLE installations (id INTEGER PRIMARY KEY, active INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE TABLE jobs (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     installation_id INTEGER NOT NULL,
     repo_id INTEGER NOT NULL,
     repo TEXT NOT NULL,
     pr INTEGER NOT NULL,
     base_sha TEXT NOT NULL,
     head_sha TEXT NOT NULL,
     trigger TEXT NOT NULL,
     -- A PR event for a head is analyzed once; each re-run gets its own key.
     dedup_key TEXT NOT NULL UNIQUE,
     state TEXT NOT NULL,
     attempts INTEGER NOT NULL DEFAULT 0,
     run_after INTEGER NOT NULL,
     lease_until INTEGER,
     check_run_id INTEGER,
     error TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX jobs_by_state ON jobs (state, run_after, id);
   CREATE INDEX jobs_by_pr ON jobs (repo_id, pr, id);`,
];

export type JobStore = ReturnType<typeof openStore>;

/** `node:sqlite` exists from Node 22.5 (without a flag from 22.13). The CLI never loads this file. */
function loadSqlite(): typeof import('node:sqlite') {
  const require = createRequire(import.meta.url);
  try {
    return require('node:sqlite') as typeof import('node:sqlite');
  } catch {
    throw new Error(`the DiffWatch App needs Node 22.13 or later for its built-in SQLite (this is ${process.version})`);
  }
}

export function sqliteAvailable(): boolean {
  try {
    loadSqlite();
    return true;
  } catch {
    return false;
  }
}

export function openStore(file: string, now: () => number = Date.now) {
  const { DatabaseSync } = loadSqlite();
  const db: Database = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  migrate(db);

  const transaction = <T>(work: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  const toJob = (row: Record<string, unknown> | undefined): Job | undefined =>
    row === undefined
      ? undefined
      : {
          id: Number(row.id), installationId: Number(row.installation_id), repoId: Number(row.repo_id), repo: String(row.repo),
          pr: Number(row.pr), baseSha: String(row.base_sha), headSha: String(row.head_sha), trigger: row.trigger as Job['trigger'],
          state: row.state as JobState, attempts: Number(row.attempts), runAfter: Number(row.run_after),
          leaseUntil: row.lease_until === null ? null : Number(row.lease_until),
          checkRunId: row.check_run_id === null ? null : Number(row.check_run_id),
          error: row.error === null ? null : String(row.error), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
        };

  return {
    /** True the first time a delivery id is seen; GitHub redelivers on timeouts, and people redeliver by hand. */
    hasDelivery(id: string): boolean {
      return db.prepare('SELECT 1 FROM deliveries WHERE id = ?').get(id) !== undefined;
    },

    recordDelivery(id: string): boolean {
      const result = db.prepare('INSERT OR IGNORE INTO deliveries (id, received_at) VALUES (?, ?)').run(id, now());
      return Number(result.changes) === 1;
    },

    setInstallation(id: number, active: boolean): void {
      db.prepare('INSERT INTO installations (id, active, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET active = excluded.active, updated_at = excluded.updated_at')
        .run(id, active ? 1 : 0, now());
    },

    isInstallationActive(id: number): boolean {
      const row = db.prepare('SELECT active FROM installations WHERE id = ?').get(id) as { active: number } | undefined;
      return row === undefined || row.active === 1; // unknown: no uninstall event seen
    },

    /**
     * Queues a job, unless the same PR event for the same head is already queued or done.
     * Older queued jobs of the PR are superseded at once; running ones are returned, to be cancelled.
     */
    enqueue(job: NewJob, maxQueued = Number.POSITIVE_INFINITY): { id: number | undefined; cancelRunning: number[]; full?: true } {
      return transaction(() => {
        // Jobs of the same PR don't count: the new one supersedes them.
        const queued = db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE installation_id = ? AND state = 'queued' AND NOT (repo_id = ? AND pr = ?)`).get(job.installationId, job.repoId, job.pr) as { n: number };
        if (Number(queued.n) >= maxQueued) return { id: undefined, cancelRunning: [], full: true };
        const key = job.trigger === 'rerun' ? `rerun:${job.repoId}:${job.pr}:${job.headSha}:${now()}:${Math.random()}` : `pr:${job.repoId}:${job.pr}:${job.headSha}`;
        const at = now();
        const inserted = db.prepare(
          `INSERT OR IGNORE INTO jobs (installation_id, repo_id, repo, pr, base_sha, head_sha, trigger, dedup_key, state, run_after, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
        ).run(job.installationId, job.repoId, job.repo, job.pr, job.baseSha, job.headSha, job.trigger, key, at, at, at);
        if (Number(inserted.changes) === 0) return { id: undefined, cancelRunning: [] };
        const id = Number(inserted.lastInsertRowid);
        // A push replaces all older work on the PR. A re-run (S1) replaces only work on its own commit:
        // re-running an old commit must not cancel the analysis of the PR's newest head.
        const sameHead = job.trigger === 'rerun' ? ' AND head_sha = ?' : '';
        const scope = job.trigger === 'rerun' ? [job.headSha] : [];
        db.prepare(`UPDATE jobs SET state = 'superseded', updated_at = ? WHERE repo_id = ? AND pr = ? AND id < ? AND state = 'queued'${sameHead}`).run(at, job.repoId, job.pr, id, ...scope);
        const running = db.prepare(`SELECT id FROM jobs WHERE repo_id = ? AND pr = ? AND id < ? AND state = 'running'${sameHead}`).all(job.repoId, job.pr, id, ...scope) as { id: number }[];
        return { id, cancelRunning: running.map((row) => Number(row.id)) };
      });
    },

    /**
     * The oldest runnable job, leased for `leaseMs`. An installation with `perInstallation` jobs
     * running gets nothing more, so one busy tenant can't take every worker.
     */
    claim(leaseMs: number, perInstallation: number): Job | undefined {
      return transaction(() => {
        const at = now();
        const row = db.prepare(
          `SELECT * FROM jobs j WHERE state = 'queued' AND run_after <= ?
             AND (SELECT COUNT(*) FROM jobs r WHERE r.installation_id = j.installation_id AND r.state = 'running') < ?
             AND COALESCE((SELECT active FROM installations i WHERE i.id = j.installation_id), 1) = 1
           ORDER BY run_after, id LIMIT 1`,
        ).get(at, perInstallation) as Record<string, unknown> | undefined;
        if (row === undefined) return undefined;
        db.prepare(`UPDATE jobs SET state = 'running', attempts = attempts + 1, lease_until = ?, updated_at = ? WHERE id = ?`).run(at + leaseMs, at, row.id as number);
        return toJob(db.prepare('SELECT * FROM jobs WHERE id = ?').get(row.id as number) as Record<string, unknown>);
      });
    },

    renewLease(id: number, leaseMs: number): void {
      db.prepare(`UPDATE jobs SET lease_until = ?, updated_at = ? WHERE id = ? AND state = 'running'`).run(now() + leaseMs, now(), id);
    },

    setCheckRun(id: number, checkRunId: number): void {
      db.prepare('UPDATE jobs SET check_run_id = ?, updated_at = ? WHERE id = ?').run(checkRunId, now(), id);
    },

    /** Only a running job finishes: one superseded or cancelled meanwhile keeps that state. */
    finish(id: number, state: 'done' | 'failed' | 'superseded' | 'cancelled', error?: string): void {
      db.prepare(`UPDATE jobs SET state = ?, error = ?, lease_until = NULL, updated_at = ? WHERE id = ? AND state = 'running'`).run(state, error ?? null, now(), id);
    },

    /** Back to the queue, to run again at `runAfter` (a transient failure or a rate limit). */
    retryLater(id: number, runAfter: number, error: string): void {
      db.prepare(`UPDATE jobs SET state = 'queued', run_after = ?, error = ?, lease_until = NULL, updated_at = ? WHERE id = ? AND state = 'running'`).run(runAfter, error, now(), id);
    },

    /** Back to the queue at once, with the attempt given back: the job was stopped, it didn't fail (L4). */
    requeue(id: number, error: string): void {
      db.prepare(`UPDATE jobs SET state = 'queued', run_after = ?, error = ?, lease_until = NULL, attempts = MAX(attempts - 1, 0), updated_at = ? WHERE id = ? AND state = 'running'`).run(now(), error, now(), id);
    },

    /** Marks a job superseded or cancelled whatever its state, unless it already finished. */
    stop(id: number, state: 'superseded' | 'cancelled'): void {
      db.prepare(`UPDATE jobs SET state = ?, lease_until = NULL, updated_at = ? WHERE id = ? AND state IN ('queued', 'running')`).run(state, now(), id);
    },

    /** Has a newer job for the same PR been queued? Then this one's result is stale. */
    isSuperseded(job: Job): boolean {
      const row = db.prepare(`SELECT 1 FROM jobs WHERE repo_id = ? AND pr = ? AND id > ? AND trigger = 'pull_request' AND head_sha != ? LIMIT 1`).get(job.repoId, job.pr, job.id, job.headSha);
      return row !== undefined || this.get(job.id)?.state === 'superseded';
    },

    /** Uninstall, or repositories removed: nothing more runs for them. Returns running ids to cancel. */
    cancelFor(installationId: number, repoIds?: number[]): number[] {
      return transaction(() => {
        const scope = repoIds === undefined ? '' : ` AND repo_id IN (${repoIds.map(() => '?').join(',') || 'NULL'})`;
        const args = [installationId, ...(repoIds ?? [])];
        const running = db.prepare(`SELECT id FROM jobs WHERE installation_id = ? AND state = 'running'${scope}`).all(...args) as { id: number }[];
        db.prepare(`UPDATE jobs SET state = 'cancelled', lease_until = NULL, updated_at = ? WHERE installation_id = ? AND state IN ('queued', 'running')${scope}`).run(now(), ...args);
        return running.map((row) => Number(row.id));
      });
    },

    /** A closed PR: queued work for it is dropped. */
    cancelPullRequest(repoId: number, pr: number): number[] {
      return transaction(() => {
        const running = db.prepare(`SELECT id FROM jobs WHERE repo_id = ? AND pr = ? AND state = 'running'`).all(repoId, pr) as { id: number }[];
        db.prepare(`UPDATE jobs SET state = 'cancelled', lease_until = NULL, updated_at = ? WHERE repo_id = ? AND pr = ? AND state IN ('queued', 'running')`).run(now(), repoId, pr);
        return running.map((row) => Number(row.id));
      });
    },

    /**
     * After a crash or restart: running jobs whose lease ran out go back to the queue, unless they
     * already used every attempt (then they failed, and say so).
     */
    recoverExpired(maxAttempts: number): { requeued: number; failed: number } {
      return transaction(() => {
        const at = now();
        const failed = db.prepare(`UPDATE jobs SET state = 'failed', error = 'stopped repeatedly (crash, timeout or restart)', lease_until = NULL, updated_at = ? WHERE state = 'running' AND lease_until < ? AND attempts >= ?`).run(at, at, maxAttempts);
        const requeued = db.prepare(`UPDATE jobs SET state = 'queued', lease_until = NULL, updated_at = ? WHERE state = 'running' AND lease_until < ?`).run(at, at);
        return { requeued: Number(requeued.changes), failed: Number(failed.changes) };
      });
    },

    /**
     * At startup. One App process owns the database (docs/DEPLOYMENT.md, "Scaling limits"), so a job
     * still marked running was left by a process that died: no live worker holds it, whatever its
     * lease says. Waiting for the lease would block its installation (claim allows `perInstallation`
     * running jobs), and nothing would recover it later. Orphans go back to the queue, or fail once
     * out of attempts; failed ones are returned so their Check Runs can be closed.
     */
    recoverOrphans(maxAttempts: number): { requeued: number; failed: Job[] } {
      return transaction(() => {
        const at = now();
        const out = db.prepare(`SELECT id FROM jobs WHERE state = 'running' AND attempts >= ?`).all(maxAttempts) as { id: number }[];
        db.prepare(`UPDATE jobs SET state = 'failed', error = 'stopped repeatedly (crash, timeout or restart)', lease_until = NULL, updated_at = ? WHERE state = 'running' AND attempts >= ?`).run(at, maxAttempts);
        const requeued = db.prepare(`UPDATE jobs SET state = 'queued', lease_until = NULL, updated_at = ? WHERE state = 'running'`).run(at);
        const failed = out.map((row) => toJob(db.prepare('SELECT * FROM jobs WHERE id = ?').get(row.id) as Record<string, unknown>)!);
        return { requeued: Number(requeued.changes), failed };
      });
    },

    /** Delivery ids are only needed for as long as GitHub might redeliver. */
    pruneDeliveries(olderThanMs: number): number {
      return Number(db.prepare('DELETE FROM deliveries WHERE received_at < ?').run(now() - olderThanMs).changes);
    },

    get(id: number): Job | undefined {
      return toJob(db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined);
    },

    list(): Job[] {
      return (db.prepare('SELECT * FROM jobs ORDER BY id').all() as Record<string, unknown>[]).map((row) => toJob(row)!);
    },

    /** For the readiness probe. */
    ping(): boolean {
      return (db.prepare('SELECT 1 AS ok').get() as { ok: number }).ok === 1;
    },

    close(): void {
      db.close();
    },
  };
}

function migrate(db: Database): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  let version = row?.version ?? 0;
  if (row === undefined) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
  if (version > MIGRATIONS.length) throw new Error(`database schema ${version} is newer than this App (${MIGRATIONS.length}): refusing to run an older App on it`);
  for (; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(MIGRATIONS[version]!);
      db.prepare('UPDATE schema_version SET version = ?').run(version + 1);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
