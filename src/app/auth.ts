// GitHub App authentication, with node:crypto only: the App's JWT (RS256), and installation tokens
// scoped to ONE repository with only the permissions an analysis needs (tenant isolation).
// Takes: app id, private key, a REST client factory. Returns: tokens, cached until shortly before expiry.
import { createSign } from 'node:crypto';
import type { Logger } from './log.js';
import { restClient } from '../github/rest.js';

/** iat 60 s in the past (clock drift), exp 9 min ahead (GitHub allows at most 10). */
export function appJwt(appId: string, privateKey: string, nowMs: number = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: appId })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(privateKey).toString('base64url');
  return `${unsigned}.${signature}`;
}

/**
 * Read code, write Check Runs and PR comments; nothing else. `metadata: read` is implied.
 * Comments on a PR go through the issues API, which accepts `pull_requests: write`.
 */
export const TOKEN_PERMISSIONS = { contents: 'read', checks: 'write', pull_requests: 'write' } as const;

export type TokenSource = {
  /** A token valid for at least 5 more minutes, for this installation and this repository only. */
  token(installationId: number, repositoryId: number): Promise<string>;
  /** Drops cached tokens of an installation (on uninstall). */
  forget(installationId: number): void;
};

export function installationTokens(
  config: { appId: string; privateKey: string; apiUrl: string },
  log: Logger,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): TokenSource {
  const cache = new Map<string, { token: string; expiresAt: number }>();
  const app = restClient(config.apiUrl, async () => appJwt(config.appId, config.privateKey, now()), fetchImpl);
  return {
    async token(installationId, repositoryId) {
      const key = `${installationId}:${repositoryId}`;
      const cached = cache.get(key);
      if (cached !== undefined && cached.expiresAt - now() > 5 * 60_000) return cached.token;
      const created = (await app.json('POST', `/app/installations/${installationId}/access_tokens`, {
        repository_ids: [repositoryId],
        permissions: TOKEN_PERMISSIONS,
      })) as { token: string; expires_at: string };
      log.secret(created.token, { temporary: true });
      cache.set(key, { token: created.token, expiresAt: Date.parse(created.expires_at) });
      return created.token;
    },
    forget(installationId) {
      for (const key of cache.keys()) if (key.startsWith(`${installationId}:`)) cache.delete(key);
    },
  };
}
