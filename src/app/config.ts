// The App's settings, read once from environment variables (see deploy/app.env.example).
// Takes: an env object. Returns: a validated AppConfig, or throws naming every problem at once.
// Secrets (private key, webhook secret) are read here and only passed to the code that needs them.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type AppConfig = {
  appId: string;
  privateKey: string;
  webhookSecret: string;
  apiUrl: string;
  port: number;
  host: string;
  dataDir: string;
  /** Analyses running at once, across all installations. */
  concurrency: number;
  /** ...and per installation, so one busy tenant can't take every slot. */
  perInstallation: number;
  /** Queued jobs one installation may have; more are refused (429) so one tenant can't flood the queue. */
  maxQueuedPerInstallation: number;
  /** Snapshot stores unused this long are deleted; they are caches. */
  storeMaxAgeMs: number;
  maxAttempts: number;
  /** Per analysis: wall time, V8 heap, and the whole process's resident memory. */
  timeoutMs: number;
  maxHeapMb: number;
  maxRssMb: number;
  maxWebhookBytes: number;
  failOnBreaking: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const problems: string[] = [];
  const text = (name: string, fallback?: string): string => {
    const value = env[name];
    if (value !== undefined && value !== '') return value;
    if (fallback !== undefined) return fallback;
    problems.push(`${name} is required`);
    return '';
  };
  const number = (name: string, fallback: number, min = 1): number => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min) problems.push(`${name} must be a whole number of at least ${min} (got '${raw}')`);
    return value;
  };

  // The key may come as a file path (preferred: never in the environment of child processes) or inline.
  let privateKey = env.DIFFWATCH_APP_PRIVATE_KEY ?? '';
  const keyPath = env.DIFFWATCH_APP_PRIVATE_KEY_PATH;
  if (privateKey === '' && keyPath) {
    try {
      privateKey = readFileSync(keyPath, 'utf8');
    } catch {
      problems.push(`DIFFWATCH_APP_PRIVATE_KEY_PATH: cannot read ${keyPath}`);
    }
  }
  if (privateKey === '') problems.push('DIFFWATCH_APP_PRIVATE_KEY_PATH (or DIFFWATCH_APP_PRIVATE_KEY) is required');
  else if (!/-----BEGIN (RSA )?PRIVATE KEY-----/.test(privateKey)) problems.push('the private key is not a PEM private key');

  const webhookSecret = text('DIFFWATCH_WEBHOOK_SECRET');
  if (webhookSecret !== '' && webhookSecret.length < 20) problems.push('DIFFWATCH_WEBHOOK_SECRET must be at least 20 characters');
  const maxHeapMb = number('DIFFWATCH_MAX_HEAP_MB', 2048, 64);
  const config: AppConfig = {
    appId: text('DIFFWATCH_APP_ID'),
    privateKey,
    webhookSecret,
    apiUrl: text('DIFFWATCH_GITHUB_API_URL', 'https://api.github.com').replace(/\/$/, ''),
    port: number('PORT', 3000, 0),
    host: text('DIFFWATCH_HOST', '0.0.0.0'),
    dataDir: resolve(text('DIFFWATCH_DATA_DIR', './data')),
    concurrency: number('DIFFWATCH_CONCURRENCY', 2),
    perInstallation: number('DIFFWATCH_PER_INSTALLATION', 1),
    maxQueuedPerInstallation: number('DIFFWATCH_MAX_QUEUED_PER_INSTALLATION', 50),
    storeMaxAgeMs: number('DIFFWATCH_STORE_MAX_AGE_DAYS', 14) * 24 * 3600_000,
    maxAttempts: number('DIFFWATCH_MAX_ATTEMPTS', 3),
    timeoutMs: number('DIFFWATCH_TIMEOUT_SECONDS', 300) * 1000,
    maxHeapMb,
    // Measured: peak RSS runs about 300 MB above the heap limit (docs/BENCHMARK_RESULTS.md, A13).
    maxRssMb: number('DIFFWATCH_MAX_RSS_MB', maxHeapMb + 400, 128),
    maxWebhookBytes: number('DIFFWATCH_MAX_WEBHOOK_BYTES', 5 * 1024 * 1024, 1024),
    failOnBreaking: env.DIFFWATCH_FAIL_ON_BREAKING === 'true',
  };
  if (config.apiUrl !== '' && !/^https:\/\//.test(config.apiUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(config.apiUrl)) {
    problems.push('DIFFWATCH_GITHUB_API_URL must be https (or http on localhost, for tests)');
  }
  if (problems.length > 0) throw new Error(`App configuration:\n- ${problems.join('\n- ')}`);
  return config;
}
