// The App's HTTP surface, on node:http: POST /webhook, GET /healthz, GET /readyz. Nothing else.
// Takes: config, the store, the worker, a logger. Returns: an http.Server (not yet listening).
// A webhook is answered quickly: verified, deduplicated, turned into a queued job; the work is async.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AppConfig } from './config.js';
import type { Logger } from './log.js';
import type { JobStore } from './store.js';
import { parseEvent, verifySignature } from './webhook.js';
import type { Worker } from './worker.js';

/** Events the App subscribes to; anything else is acknowledged and dropped. */
export const EVENTS = new Set(['pull_request', 'check_run', 'check_suite', 'installation', 'installation_repositories', 'ping']);

export function createAppServer(deps: { config: Pick<AppConfig, 'webhookSecret' | 'maxWebhookBytes' | 'maxQueuedPerInstallation'>; store: JobStore; worker: Worker; log: Logger }) {
  const { config, store, worker, log } = deps;
  const reply = (res: ServerResponse, status: number, body: object) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  };

  async function webhook(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return reply(res, 415, { error: 'send application/json' });
    const raw = await readBody(req, config.maxWebhookBytes);
    if (raw === undefined) return reply(res, 413, { error: 'payload too large' });
    // The signature covers the exact bytes: verify before parsing anything.
    if (!verifySignature(config.webhookSecret, raw, header(req, 'x-hub-signature-256'))) {
      log.warn('webhook.bad-signature', { delivery: header(req, 'x-github-delivery') });
      return reply(res, 401, { error: 'bad signature' });
    }
    const event = header(req, 'x-github-event');
    const delivery = header(req, 'x-github-delivery');
    if (event === undefined || !EVENTS.has(event)) return reply(res, 202, { ignored: `event ${event ?? '(none)'}` });
    if (delivery === undefined || !/^[\w-]{1,100}$/.test(delivery)) return reply(res, 400, { error: 'missing delivery id' });
    if (store.hasDelivery(delivery)) return reply(res, 200, { duplicate: true });
    // From here to the end nothing awaits, so no second request runs between the check above and
    // recordDelivery below. A delivery is remembered only once it was handled: a full queue (429), an
    // error (500) or a crash leaves it unrecorded, so GitHub's redelivery is handled, not dropped as a
    // duplicate. Handling twice is harmless: a PR head is queued once (dedup key), the rest is idempotent.
    const [status, body] = handle(event, delivery, raw);
    if (status < 300) store.recordDelivery(delivery);
    return reply(res, status, body);
  }

  function handle(event: string, delivery: string, raw: Buffer): [number, object] {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
    } catch {
      return [400, { error: 'invalid JSON' }];
    }
    if (event === 'ping') return [200, { pong: true }];
    const action = parseEvent(event, payload);
    switch (action.kind) {
      case 'analyze': {
        // Only `created` and `unsuspend` make an installation active again (L7): a late or replayed
        // PR event for a suspended or removed installation is not work to do.
        if (!store.isInstallationActive(action.installationId)) return [202, { ignored: 'installation suspended or removed' }];
        const { id, cancelRunning, full } = store.enqueue(action, config.maxQueuedPerInstallation);
        if (full) {
          log.warn('webhook.queue-full', { delivery, installation: action.installationId, repo: action.repo, pr: action.pr });
          return [429, { queued: null, reason: 'too many queued analyses for this installation' }];
        }
        worker.cancel(cancelRunning);
        worker.wake();
        log.info('webhook.queued', { delivery, job: id, installation: action.installationId, repo: action.repo, pr: action.pr, trigger: action.trigger, duplicate: id === undefined });
        return [202, { queued: id ?? null }];
      }
      case 'close':
        worker.cancel(store.cancelPullRequest(action.repoId, action.pr));
        return [202, { closed: action.pr }];
      case 'install':
        store.setInstallation(action.installationId, true);
        return [202, { installed: action.installationId }];
      case 'uninstall':
        store.setInstallation(action.installationId, false);
        worker.cancel(store.cancelFor(action.installationId));
        worker.removeStores(action.installationId);
        log.info('installation.removed', { installation: action.installationId });
        return [202, { uninstalled: action.installationId }];
      case 'repos-removed':
        worker.cancel(store.cancelFor(action.installationId, action.repoIds));
        worker.removeStores(action.installationId, action.repoIds);
        return [202, { removed: action.repoIds.length }];
      case 'ignore':
        return [202, { ignored: action.reason }];
    }
  }

  // A webhook is small and sent at once: slow senders are cut off instead of holding connections.
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000, keepAliveTimeout: 5_000 }, (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && path === '/healthz') return reply(res, 200, { ok: true });
    if (req.method === 'GET' && path === '/readyz') {
      let database = false;
      try {
        database = store.ping();
      } catch {
        database = false;
      }
      const ready = database && worker.healthy();
      return reply(res, ready ? 200 : 503, { database, worker: worker.healthy(), running: worker.runningCount() });
    }
    if (path === '/webhook') {
      if (req.method !== 'POST') return reply(res, 405, { error: 'POST only' });
      webhook(req, res).catch((error: unknown) => {
        log.error('webhook.error', { error });
        if (!res.headersSent) reply(res, 500, { error: 'internal error' });
      });
      return;
    }
    reply(res, 404, { error: 'not found' });
  });
  return server;
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** The body, or undefined once it passes `limit` bytes (the rest is not read into memory). */
function readBody(req: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      return resolve(undefined);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) over = true;
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(over ? undefined : Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
