#!/usr/bin/env node
// Starts the DiffWatch GitHub App: config, database, worker, HTTP server, graceful shutdown.
// Takes: environment variables (deploy/app.env.example). Returns: a running process.
// Run with `node dist/app/main.js`. Needs Node 22.13+ for the built-in SQLite (decision #75).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { installationTokens } from './auth.js';
import { loadConfig } from './config.js';
import { createLogger } from './log.js';
import { createAppServer } from './server.js';
import { openStore } from './store.js';
import { createWorker } from './worker.js';

function main(): void {
  const log = createLogger();
  const config = loadConfig(process.env);
  log.secret(config.webhookSecret);
  log.secret(config.privateKey);
  // The key and secret stay in this process; analysis processes get neither (runner.ts).
  delete process.env.DIFFWATCH_APP_PRIVATE_KEY;
  delete process.env.DIFFWATCH_WEBHOOK_SECRET;

  mkdirSync(config.dataDir, { recursive: true });
  const store = openStore(join(config.dataDir, 'diffwatch.sqlite'));
  const tokens = installationTokens(config, log);
  const worker = createWorker({ config, store, tokens, log });
  const server = createAppServer({ config, store, worker, log });
  // Delivery ids are kept a week: long enough for any GitHub redelivery.
  // Stores are caches: unused ones are deleted after DIFFWATCH_STORE_MAX_AGE_DAYS.
  const prune = setInterval(() => {
    store.pruneDeliveries(7 * 24 * 3600_000);
    const removed = worker.pruneStores(config.storeMaxAgeMs);
    if (removed > 0) log.info('stores.pruned', { removed });
  }, 3600_000);

  worker.start();
  server.listen(config.port, config.host, () => log.info('app.listening', { port: config.port, host: config.host, concurrency: config.concurrency }));

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info('app.stopping', { signal });
    clearInterval(prune);
    server.close();
    // Running analyses get 25 s (a container's default stop grace is 30 s), then go back to the queue.
    void worker.stop(25_000).then(() => {
      store.close();
      log.info('app.stopped');
      process.exit(0);
    });
  };
  // L9: an error nothing caught is logged (secrets redacted) and ends the process with code 1, so the
  // container restarts it; running jobs are then recovered at startup (H2) instead of half-handled.
  const fatal = (kind: string) => (error: unknown) => {
    log.error('app.fatal', { kind, error: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  };
  process.on('uncaughtException', fatal('uncaughtException'));
  process.on('unhandledRejection', fatal('unhandledRejection'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
