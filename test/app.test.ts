// End-to-end and unit tests for the GitHub App (Phase 2b): signed webhooks in over HTTP, jobs in
// SQLite, the PR read through a fake GitHub API, analysis in a child process, and the Check Run
// and comment written back. The report must equal what the CLI says for the same commits.
import { execFileSync } from 'node:child_process';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { commentBody, conclusionFor } from '../src/action/publish.js';
import { analyze } from '../src/analyze.js';
import { appJwt, installationTokens, TOKEN_PERMISSIONS } from '../src/app/auth.js';
import { loadConfig } from '../src/app/config.js';
import { createLogger, redact } from '../src/app/log.js';
import { runAnalysis } from '../src/app/runner.js';
import { createAppServer } from '../src/app/server.js';
import { openStore, sqliteAvailable, type JobStore } from '../src/app/store.js';
import { parseEvent, verifySignature } from '../src/app/webhook.js';
import { createWorker, type Worker } from '../src/app/worker.js';
import { formatText } from '../src/report/text.js';
import { INSTALLATION_TOKEN, startFakeGitHub, type FakeGitHub } from './helpers/fakeGitHub.js';

const repo = inject('fixtureRepo');
const CHILD = resolve(import.meta.dirname, '../dist/app/analysisChild.js');
const SNAPSHOT_CHILD = resolve(import.meta.dirname, '../dist/app/snapshotChild.js');
const SECRET = 'webhook-secret-for-tests-0123456789';
const APP_ID = '12345';
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const sha = (ref: string) => execFileSync('git', ['-C', repo, 'rev-parse', ref], { encoding: 'utf8' }).trim();
const sign = (body: string) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;

function prEvent(head: string, options: { action?: string; pr?: number; base?: string } = {}) {
  return {
    action: options.action ?? 'synchronize',
    installation: { id: 7 },
    repository: { id: 99, full_name: 'o/r' },
    pull_request: { number: options.pr ?? 1, base: { sha: sha(options.base ?? 'base') }, head: { sha: sha(head) } },
  };
}

// ---------------------------------------------------------------------------------------------
describe('webhook signature and event parsing', () => {
  it('accepts only the exact HMAC of the exact bytes', () => {
    const body = Buffer.from('{"a":1}');
    expect(verifySignature(SECRET, body, sign('{"a":1}'))).toBe(true);
    expect(verifySignature(SECRET, body, sign('{"a":2}'))).toBe(false);
    expect(verifySignature(SECRET, body, undefined)).toBe(false);
    expect(verifySignature(SECRET, body, 'sha256=00')).toBe(false); // wrong length: no timing compare
    expect(verifySignature('another-secret-0123456789', body, sign('{"a":1}'))).toBe(false);
  });

  it('turns events into actions, and ignores what it does not handle', () => {
    expect(parseEvent('pull_request', prEvent('return-type'))).toMatchObject({ kind: 'analyze', pr: 1, repo: 'o/r', trigger: 'pull_request' });
    expect(parseEvent('pull_request', prEvent('return-type', { action: 'labeled' }))).toMatchObject({ kind: 'ignore' });
    expect(parseEvent('pull_request', prEvent('return-type', { action: 'closed' }))).toEqual({ kind: 'close', installationId: 7, repoId: 99, pr: 1 });
    expect(parseEvent('installation', { action: 'deleted', installation: { id: 7 } })).toEqual({ kind: 'uninstall', installationId: 7 });
    expect(parseEvent('installation_repositories', { action: 'removed', installation: { id: 7 }, repositories_removed: [{ id: 99 }] })).toEqual({ kind: 'repos-removed', installationId: 7, repoIds: [99] });
    const rerun = { action: 'rerequested', installation: { id: 7 }, repository: { id: 99, full_name: 'o/r' }, check_run: { name: 'DiffWatch', pull_requests: [{ number: 1, base: { sha: sha('base') }, head: { sha: sha('return-type') } }] } };
    expect(parseEvent('check_run', rerun)).toMatchObject({ kind: 'analyze', trigger: 'rerun' });
    expect(parseEvent('check_run', { ...rerun, check_run: { ...rerun.check_run, name: 'CI' } })).toMatchObject({ kind: 'ignore' });
    // Malformed input is ignored, never half-handled.
    expect(parseEvent('pull_request', { ...prEvent('return-type'), repository: { id: 99, full_name: '../../etc' } })).toMatchObject({ kind: 'ignore' });
    expect(parseEvent('pull_request', { ...prEvent('return-type'), installation: { id: -1 } })).toMatchObject({ kind: 'ignore' });
  });
});

describe('app authentication', () => {
  it('signs a JWT GitHub accepts: RS256, issuer, expiry within 10 minutes', () => {
    const now = Date.UTC(2026, 11, 9);
    const [header, payload] = appJwt(APP_ID, privateKey, now).split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part!, 'base64url').toString()) as Record<string, unknown>);
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(payload).toEqual({ iss: APP_ID, iat: now / 1000 - 60, exp: now / 1000 + 540 });
  });

  it('asks for a token scoped to one repository, with minimal permissions, and caches it', async () => {
    const fake = await startFakeGitHub(repo, publicKey, APP_ID);
    try {
      const tokens = installationTokens({ appId: APP_ID, privateKey, apiUrl: fake.url }, createLogger(() => {}));
      expect(await tokens.token(7, 99)).toBe(INSTALLATION_TOKEN);
      expect(await tokens.token(7, 99)).toBe(INSTALLATION_TOKEN);
      const asked = fake.requests.filter((r) => r.path.endsWith('/access_tokens'));
      expect(asked).toHaveLength(1);
      expect(asked[0]!.body).toEqual({ repository_ids: [99], permissions: TOKEN_PERMISSIONS });
    } finally {
      await fake.close();
    }
  });
});

describe('logs and config', () => {
  it('redacts registered secrets and token-shaped text', () => {
    const lines: string[] = [];
    const log = createLogger((line) => lines.push(line));
    log.secret('my-webhook-secret-value');
    log.info('x', { a: 'my-webhook-secret-value', b: INSTALLATION_TOKEN, c: 'Authorization: Bearer abc.def', d: new Error(`failed with ${INSTALLATION_TOKEN}`) });
    expect(lines[0]).not.toContain('my-webhook-secret-value');
    expect(lines[0]).not.toContain(INSTALLATION_TOKEN);
    expect(lines[0]).not.toContain('abc.def');
    expect(redact(privateKey, []).trim()).toBe('[redacted]');
  });

  it('names every configuration problem at once, and needs https', () => {
    const missing = (() => { try { loadConfig({}); return ''; } catch (error) { return (error as Error).message; } })();
    for (const name of ['DIFFWATCH_APP_ID is required', 'DIFFWATCH_APP_PRIVATE_KEY_PATH', 'DIFFWATCH_WEBHOOK_SECRET is required']) expect(missing).toContain(name);
    const ok = { DIFFWATCH_APP_ID: '1', DIFFWATCH_APP_PRIVATE_KEY: privateKey, DIFFWATCH_WEBHOOK_SECRET: SECRET };
    expect(loadConfig(ok).maxRssMb).toBe(2048 + 400);
    expect(() => loadConfig({ ...ok, DIFFWATCH_GITHUB_API_URL: 'http://evil.example' })).toThrow(/https/);
    expect(() => loadConfig({ ...ok, DIFFWATCH_WEBHOOK_SECRET: 'short' })).toThrow(/at least 20/);
  });
});

describe('analysis child process limits', () => {
  it('a run over its time is stopped and reported incomplete, not hung', async () => {
    const report = await runAnalysis({ repo, base: 'base', head: 'return-type' }, { timeoutMs: 1, maxHeapMb: 512, maxRssMb: 4096 }, undefined, CHILD);
    expect(report.incomplete?.[0]?.limit).toBe('timeout');
    expect(report.findings).toEqual([]);
  });

  it('a run over its resident-memory limit is stopped by the watchdog', async () => {
    const report = await runAnalysis({ repo, base: 'base', head: 'return-type' }, { timeoutMs: 60_000, maxHeapMb: 512, maxRssMb: 1, pollMs: 20 }, undefined, CHILD);
    expect(report.incomplete?.[0]?.limit).toBe('memory');
  });

  it('the child gets no secret from the environment', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dw-child-'));
    const spy = join(dir, 'child.mjs');
    writeFileSync(spy, "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(JSON.stringify({ error: JSON.stringify(process.env) })));");
    process.env.DIFFWATCH_WEBHOOK_SECRET = 'should-not-leak-0123456789';
    try {
      const failure = await runAnalysis({ repo, base: 'base', head: 'return-type' }, { timeoutMs: 10_000, maxHeapMb: 128, maxRssMb: 4096 }, undefined, spy).catch((e: Error) => e.message);
      const env = JSON.parse(String(failure)) as Record<string, string>;
      // Only what runner.ts passes (macOS adds __CF_USER_TEXT_ENCODING to every process itself).
      expect(Object.keys(env).filter((key) => !key.startsWith('__CF')).sort()).toEqual(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT', 'PATH']);
      expect(JSON.stringify(env)).not.toContain('should-not-leak');
    } finally {
      delete process.env.DIFFWATCH_WEBHOOK_SECRET;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a cancelled run rejects at once', async () => {
    const controller = new AbortController();
    const running = runAnalysis({ repo, base: 'base', head: 'return-type' }, { timeoutMs: 60_000, maxHeapMb: 512, maxRssMb: 4096 }, controller.signal, CHILD);
    controller.abort();
    await expect(running).rejects.toThrow(/cancelled/);
  });
});

// ---------------------------------------------------------------------------------------------
describe.skipIf(!sqliteAvailable())('job store', () => {
  const job = (head: string, pr = 1) => ({ installationId: 7, repoId: 99, repo: 'o/r', pr, baseSha: 'b'.repeat(40), headSha: head.repeat(40), trigger: 'pull_request' as const });

  it('deduplicates deliveries and identical PR events', () => {
    const store = openStore(':memory:');
    expect(store.recordDelivery('d1')).toBe(true);
    expect(store.recordDelivery('d1')).toBe(false);
    expect(store.enqueue(job('a')).id).toBeDefined();
    expect(store.enqueue(job('a')).id).toBeUndefined();
  });

  it('a newer push supersedes queued work and names running work to cancel', () => {
    const store = openStore(':memory:');
    const first = store.enqueue(job('a')).id!;
    const second = store.enqueue(job('b')).id!;
    expect(store.get(first)!.state).toBe('superseded');
    const claimed = store.claim(60_000, 1)!;
    expect(claimed.id).toBe(second);
    expect(store.enqueue(job('c')).cancelRunning).toEqual([second]);
    expect(store.isSuperseded(claimed)).toBe(true);
  });

  it('a re-run of an older commit does not supersede the work on the newest head (S1)', () => {
    const store = openStore(':memory:');
    store.enqueue(job('a'));
    const newest = store.enqueue(job('b')).id!;
    const rerun = store.enqueue({ ...job('a'), trigger: 'rerun' });
    expect(rerun.cancelRunning).toEqual([]);
    expect(store.get(newest)!.state).toBe('queued');
    expect(store.get(rerun.id!)!.state).toBe('queued');
    // A re-run of the same head does replace that head's older job.
    const again = store.enqueue({ ...job('b'), trigger: 'rerun' }).id!;
    expect(store.get(newest)!.state).toBe('superseded');
    expect(store.get(again)!.state).toBe('queued');
  });

  it('a job stopped by a shutdown goes back to the queue with its attempt given back (L4)', () => {
    const store = openStore(':memory:');
    const id = store.enqueue(job('a')).id!;
    expect(store.claim(60_000, 1)!.attempts).toBe(1);
    store.requeue(id, 'stopped by shutdown');
    expect(store.get(id)).toMatchObject({ state: 'queued', attempts: 0 });
  });

  it('one installation cannot take every worker', () => {
    const store = openStore(':memory:');
    store.enqueue(job('a', 1));
    store.enqueue(job('b', 2));
    store.enqueue({ ...job('c', 3), installationId: 8 });
    const claimed = [store.claim(60_000, 1), store.claim(60_000, 1), store.claim(60_000, 1)];
    expect(claimed.map((j) => j?.installationId)).toEqual([7, 8, undefined]);
  });

  it('one installation can queue only so much; a new push to a queued PR still fits', () => {
    const store = openStore(':memory:');
    expect(store.enqueue(job('a', 1), 2).id).toBeDefined();
    expect(store.enqueue(job('b', 2), 2).id).toBeDefined();
    expect(store.enqueue(job('c', 3), 2)).toMatchObject({ id: undefined, full: true });
    expect(store.enqueue(job('d', 2), 2).id).toBeDefined(); // supersedes PR 2's queued job
    expect(store.enqueue({ ...job('e', 4), installationId: 8 }, 2).id).toBeDefined(); // another tenant
  });

  it('after a crash, expired leases go back to the queue until attempts run out', () => {
    let clock = 1_000;
    const store = openStore(':memory:', () => clock);
    const id = store.enqueue(job('a')).id!;
    store.claim(100, 1);
    clock += 1_000;
    expect(store.recoverExpired(2)).toEqual({ requeued: 1, failed: 0 });
    store.claim(100, 1);
    clock += 1_000;
    expect(store.recoverExpired(2)).toEqual({ requeued: 0, failed: 1 });
    expect(store.get(id)!.state).toBe('failed');
  });

  it('at startup every running job is an orphan, even with a lease left, so a crash never blocks an installation (H2)', () => {
    let clock = 1_000;
    const store = openStore(':memory:', () => clock);
    const first = store.enqueue(job('a', 1)).id!;
    store.claim(15 * 60_000, 1);
    store.setCheckRun(first, 99);
    clock += 60_000; // restarted a minute later: the lease has 14 minutes left
    const second = store.enqueue(job('b', 2)).id!;
    const recovered = store.recoverOrphans(3);
    expect(recovered).toMatchObject({ requeued: 1 });
    expect(recovered.failed).toEqual([]);
    expect(store.claim(15 * 60_000, 1)?.id).toBe(first);
    store.finish(first, 'done');
    expect(store.claim(15 * 60_000, 1)?.id).toBe(second);
  });

  it('an orphan out of attempts fails, and is returned with its Check Run so it can be closed (H2)', () => {
    const store = openStore(':memory:');
    const id = store.enqueue(job('a', 1)).id!;
    store.claim(60_000, 1);
    store.setCheckRun(id, 42);
    const recovered = store.recoverOrphans(1);
    expect(recovered.requeued).toBe(0);
    expect(recovered.failed.map((j) => [j.id, j.checkRunId, j.state])).toEqual([[id, 42, 'failed']]);
  });

  it('uninstall cancels everything of that installation only; migrations are idempotent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dw-db-'));
    try {
      const file = join(dir, 'db.sqlite');
      let store = openStore(file);
      store.enqueue(job('a', 1));
      store.enqueue({ ...job('b', 2), installationId: 8 });
      store.cancelFor(7);
      store.close();
      store = openStore(file); // reopening runs no migration twice
      expect(store.list().map((j) => [j.installationId, j.state])).toEqual([[7, 'cancelled'], [8, 'queued']]);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe.skipIf(!sqliteAvailable())('the App end to end, against a fake GitHub', () => {
  let fake: FakeGitHub;
  let dataDir: string;
  let store: JobStore;
  let worker: Worker;
  let appUrl: string;
  let server: ReturnType<typeof createAppServer>;
  const logLines: string[] = [];

  beforeAll(async () => {
    fake = await startFakeGitHub(repo, publicKey, APP_ID);
  });
  afterAll(async () => {
    await fake.close();
  });

  async function startApp(options: { start?: boolean; maxAttempts?: number; maxQueued?: number } = {}) {
    dataDir = mkdtempSync(join(tmpdir(), 'dw-app-'));
    const log = createLogger((line) => logLines.push(line));
    const config = {
      apiUrl: fake.url, dataDir, concurrency: 2, perInstallation: 1, maxAttempts: options.maxAttempts ?? 3,
      timeoutMs: 120_000, maxHeapMb: 1024, maxRssMb: 4096, failOnBreaking: false, webhookSecret: SECRET, maxWebhookBytes: 1024 * 1024, maxQueuedPerInstallation: options.maxQueued ?? 50,
    };
    store = openStore(join(dataDir, 'db.sqlite'));
    worker = createWorker({ config, store, tokens: installationTokens({ appId: APP_ID, privateKey, apiUrl: fake.url }, log), log, childPath: CHILD, snapshotChildPath: SNAPSHOT_CHILD, pollMs: 20, retryDelayMs: () => 0 });
    server = createAppServer({ config, store, worker, log });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    appUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    if (options.start !== false) worker.start();
  }

  afterEach(async () => {
    await worker.stop(0);
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
    fake.requests.length = 0;
    fake.checkRuns.clear();
    fake.comments.clear();
    fake.fail = () => undefined;
    fake.tamper = (_path, body) => body;
    fake.delay = () => 0;
  });

  const deliver = (event: string, payload: object, delivery: string, signature?: string) => {
    const body = JSON.stringify(payload);
    return fetch(`${appUrl}/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': event, 'x-github-delivery': delivery, 'x-hub-signature-256': signature ?? sign(body) },
      body,
    });
  };

  async function until(condition: () => boolean, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('condition not reached');
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  async function settled(timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (store.list().every((j) => j.state !== 'queued' && j.state !== 'running')) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`jobs did not settle: ${JSON.stringify(store.list())}`);
  }

  it('a PR event yields the same report as the CLI, as a completed Check Run and a sticky comment', async () => {
    await startApp();
    fake.pullHeads.set(1, sha('return-type'));
    const response = await deliver('pull_request', prEvent('return-type'), 'delivery-1');
    expect(response.status).toBe(202);
    await settled();

    const base = sha('base');
    const head = sha('return-type');
    const cli = analyze({ repo, base, head });
    expect([...fake.checkRuns.values()]).toEqual([
      expect.objectContaining({ head_sha: head, status: 'completed', conclusion: conclusionFor(cli, false) }),
    ]);
    // The comment is the CLI's report, plus the privacy-safe "Not useful?" links publish adds (decision #53).
    const withoutFeedback = (body: string) => body.split('\n').filter((line) => !line.startsWith('<sub>[Not useful?]')).join('\n');
    expect([...fake.comments.values()].map((c) => withoutFeedback(c.body))).toEqual([withoutFeedback(commentBody(formatText(cli), head))]);
    // The links go to a public tracker: for a repo of unknown visibility they carry no file or symbol name.
    const links = [...fake.comments.values()][0]!.body.split('\n').filter((line) => line.startsWith('<sub>[Not useful?]'));
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(decodeURIComponent(link)).not.toMatch(/math\.ts|#add/);
    expect(store.list().map((j) => j.state)).toEqual(['done']);
    // Every repository call used the installation token; none leaked into a log line.
    expect(fake.requests.filter((r) => r.path.startsWith('/repos/')).every((r) => r.auth === `Bearer ${INSTALLATION_TOKEN}`)).toBe(true);
    expect(logLines.join('\n')).not.toContain(INSTALLATION_TOKEN);
  });

  it('a redelivered webhook is not analyzed twice; a bad signature or an oversized body is refused', async () => {
    await startApp();
    fake.pullHeads.set(1, sha('return-type'));
    expect((await deliver('pull_request', prEvent('return-type'), 'dup-1')).status).toBe(202);
    expect((await deliver('pull_request', prEvent('return-type'), 'dup-1')).status).toBe(200);
    expect((await deliver('pull_request', prEvent('return-type'), 'dup-2')).status).toBe(202); // same head: same job
    expect((await deliver('pull_request', prEvent('return-type'), 'bad', 'sha256=' + '0'.repeat(64))).status).toBe(401);
    const big = await fetch(`${appUrl}/webhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(2 * 1024 * 1024) });
    expect(big.status).toBe(413);
    await settled();
    expect(store.list()).toHaveLength(1);
  });

  it('a newer push supersedes the older one: only the newest head gets a report', async () => {
    await startApp({ start: false });
    fake.pullHeads.set(1, sha('rename-export'));
    await deliver('pull_request', prEvent('return-type'), 'push-1');
    await deliver('pull_request', prEvent('rename-export'), 'push-2');
    worker.start();
    await settled();
    expect(store.list().map((j) => j.state)).toEqual(['superseded', 'done']);
    expect([...fake.checkRuns.values()].map((r) => r.head_sha)).toEqual([sha('rename-export')]);
  });

  it('a transient GitHub failure is retried; a permanent one fails neutral with the reason', async () => {
    await startApp({ maxAttempts: 2 });
    fake.pullHeads.set(1, sha('return-type'));
    // 3 failures: the REST client's own 3 tries, so the job itself must retry.
    let failures = 3;
    fake.fail = (method, path) => (path.includes('/git/trees/') && failures-- > 0 ? 502 : undefined);
    await deliver('pull_request', prEvent('return-type'), 'flaky');
    await settled();
    expect(store.list().map((j) => [j.state, j.attempts])).toEqual([['done', 2]]);

    fake.fail = (method, path) => (path.includes('/compare/') ? 404 : undefined);
    fake.pullHeads.set(2, sha('rename-export'));
    await deliver('pull_request', prEvent('rename-export', { pr: 2 }), 'gone');
    await settled();
    expect(store.list()[1]!.state).toBe('failed');
    expect([...fake.checkRuns.values()].at(-1)).toMatchObject({ status: 'completed', conclusion: 'neutral', output: { title: 'Not analyzed' } });
  });

  it('after a crash on the last attempt, a restart closes the orphan\'s Check Run instead of leaving it in progress (H2)', async () => {
    await startApp({ start: false, maxAttempts: 1 });
    fake.pullHeads.set(1, sha('return-type'));
    await deliver('pull_request', prEvent('return-type'), 'orphan');
    const job = store.claim(15 * 60_000, 1)!; // the "crashed" run: still running, lease not expired
    fake.checkRuns.set(77, { head_sha: sha('return-type'), status: 'in_progress' });
    store.setCheckRun(job.id, 77);
    worker.start();
    const deadline = Date.now() + 10_000;
    while (fake.checkRuns.get(77)?.status !== 'completed' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(fake.checkRuns.get(77)).toMatchObject({ status: 'completed', conclusion: 'neutral', output: { title: 'Not analyzed' } });
    expect(store.get(job.id)!.state).toBe('failed');
  });

  it('a Check Run created just before a crash is found again by its external id, not created twice (M1)', async () => {
    await startApp({ start: false });
    fake.pullHeads.set(1, sha('return-type'));
    await deliver('pull_request', prEvent('return-type'), 'dup-check');
    const job = store.claim(15 * 60_000, 1)!;
    // The "crashed" attempt: GitHub created the Check Run, but its id never reached the database.
    fake.checkRuns.set(55, { head_sha: sha('return-type'), status: 'in_progress', external_id: `diffwatch-job-${job.id}` });
    worker.start();
    await settled();
    expect([...fake.checkRuns.keys()]).toEqual([55]);
    expect(fake.checkRuns.get(55)).toMatchObject({ status: 'completed' });
    expect(store.get(job.id)!.checkRunId).toBe(55);
  });

  it('a snapshot that fails verification is not analyzed, and says why', async () => {
    await startApp();
    fake.pullHeads.set(1, sha('return-type'));
    fake.tamper = (path, body) => {
      if (!path.includes('/git/trees/')) return body;
      const tree = JSON.parse(body.toString()) as { tree: { path: string }[] };
      tree.tree = tree.tree.filter((entry) => !entry.path.endsWith('math.ts'));
      return Buffer.from(JSON.stringify(tree));
    };
    await deliver('pull_request', prEvent('return-type'), 'tampered');
    await settled();
    expect(store.list().map((j) => [j.state, j.attempts])).toEqual([['failed', 1]]);
    expect([...fake.checkRuns.values()][0]).toMatchObject({ conclusion: 'neutral', output: { summary: expect.stringContaining("not GitHub's") } });
    expect(fake.comments.size).toBe(0);
  });

  it('uninstall cancels queued work and deletes that installation\'s stored snapshots', async () => {
    await startApp();
    fake.pullHeads.set(1, sha('return-type'));
    await deliver('pull_request', prEvent('return-type'), 'before-uninstall');
    await settled();
    expect(existsSync(join(dataDir, 'stores', '7'))).toBe(true);
    await worker.stop(0);
    await deliver('pull_request', prEvent('rename-export', { pr: 2 }), 'queued-then-uninstalled');
    await deliver('installation', { action: 'deleted', installation: { id: 7 } }, 'uninstall');
    expect(store.list().map((j) => j.state)).toEqual(['done', 'cancelled']);
    expect(existsSync(join(dataDir, 'stores', '7'))).toBe(false);
  });

  it('a PR event does not re-activate a suspended installation (L7)', async () => {
    await startApp({ start: false });
    await deliver('installation', { action: 'suspend', installation: { id: 7 } }, 'suspend');
    const response = await deliver('pull_request', prEvent('return-type'), 'after-suspend');
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ ignored: expect.stringContaining('suspended') });
    expect(store.list()).toEqual([]);
    expect(store.isInstallationActive(7)).toBe(false);
  });

  it('a shutdown during a snapshot requeues the job and leaves its Check Run in progress (L4)', async () => {
    await startApp();
    fake.pullHeads.set(1, sha('return-type'));
    fake.delay = (path) => (path.includes('/compare/') ? 3_000 : 0);
    await deliver('pull_request', prEvent('return-type'), 'slow');
    await until(() => store.list()[0]?.state === 'running' && fake.checkRuns.size === 1);
    await worker.stop(0);
    await until(() => store.list()[0]?.state === 'queued');
    expect(store.list()[0]).toMatchObject({ state: 'queued', attempts: 0 });
    expect([...fake.checkRuns.values()][0]).toMatchObject({ status: 'in_progress' });
    expect(logLines.join('\n')).toContain('job.requeued');
  });

  it('uninstall during a snapshot leaves no stored files behind (L5)', async () => {
    await startApp();
    fake.pullHeads.set(1, sha('return-type'));
    fake.delay = (path) => (path.includes('/git/trees/') ? 1_000 : 0);
    await deliver('pull_request', prEvent('return-type'), 'slow-2');
    await until(() => existsSync(join(dataDir, 'stores', '7')));
    await deliver('installation', { action: 'deleted', installation: { id: 7 } }, 'uninstall-2');
    await settled();
    await new Promise((r) => setTimeout(r, 1_500)); // past the held answer, had the snapshot gone on
    expect(existsSync(join(dataDir, 'stores', '7'))).toBe(false);
  });

  it('a refusal reason from the snapshot is shown in a code span in the Check Run (S2)', async () => {
    await startApp();
    fake.pullHeads.set(1, sha('return-type'));
    fake.tamper = (path, body) => (path.includes('/git/trees/') ? Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), truncated: true })) : body);
    await deliver('pull_request', prEvent('return-type'), 'truncated');
    await settled();
    const summary = [...fake.checkRuns.values()][0]!.output!.summary;
    expect(summary).toMatch(/`[^`]*is too long for the GitHub API \(truncated\)[^`]*`/);
  });

  it('a full queue answers 429 and queues nothing more for that installation', async () => {
    await startApp({ start: false, maxQueued: 1 });
    expect((await deliver('pull_request', prEvent('return-type', { pr: 1 }), 'q1')).status).toBe(202);
    expect((await deliver('pull_request', prEvent('rename-export', { pr: 2 }), 'q2')).status).toBe(429);
    expect(store.list()).toHaveLength(1);
  });

  it('a delivery refused for a full queue or a failure is not remembered, so its redelivery is handled (M4)', async () => {
    await startApp({ start: false, maxQueued: 1 });
    expect((await deliver('pull_request', prEvent('return-type', { pr: 1 }), 'm1')).status).toBe(202);
    expect((await deliver('pull_request', prEvent('rename-export', { pr: 2 }), 'm2')).status).toBe(429);
    store.finish(store.claim(60_000, 5)!.id, 'done'); // the queue has room again
    expect((await deliver('pull_request', prEvent('rename-export', { pr: 2 }), 'm2')).status).toBe(202);
    expect(store.list()).toHaveLength(2);

    const enqueue = store.enqueue;
    store.enqueue = () => { throw new Error('database is locked'); };
    expect((await deliver('pull_request', prEvent('return-type', { pr: 3 }), 'm3')).status).toBe(500);
    store.enqueue = enqueue;
    store.finish(store.claim(60_000, 5)!.id, 'done');
    expect((await deliver('pull_request', prEvent('return-type', { pr: 3 }), 'm3')).status).toBe(202);
    expect((await deliver('pull_request', prEvent('return-type', { pr: 3 }), 'm3')).status).toBe(200); // now a real duplicate
    expect(store.list()).toHaveLength(3);
  });

  it('stores unused for longer than the limit are pruned; recent ones stay', async () => {
    await startApp();
    fake.pullHeads.set(1, sha('return-type'));
    await deliver('pull_request', prEvent('return-type'), 'prune-1');
    await settled();
    expect(worker.pruneStores(60_000)).toBe(0); // just used
    writeFileSync(join(dataDir, 'stores', '7', '99.git', 'last-used'), '0');
    expect(worker.pruneStores(60_000)).toBe(1);
    expect(existsSync(join(dataDir, 'stores', '7', '99.git'))).toBe(false);
  });

  it('health and readiness probes', async () => {
    await startApp();
    expect((await fetch(`${appUrl}/healthz`)).status).toBe(200);
    expect(await (await fetch(`${appUrl}/readyz`)).json()).toMatchObject({ database: true, worker: true });
    await worker.stop(0);
    expect((await fetch(`${appUrl}/readyz`)).status).toBe(503);
    expect((await fetch(`${appUrl}/webhook`)).status).toBe(405);
    expect((await fetch(`${appUrl}/other`)).status).toBe(404);
  });
});
