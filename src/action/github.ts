// The GitHub REST calls the Action makes, with Node's built-in fetch (no SDK dependency).
// Takes: API URL, "owner/repo", PR number and token. Returns: a GitHubApi (see publish.ts).
// Transient failures are retried a bounded number of times (decision #56); every other error is
// a GitHubError carrying GitHub's own message, which says what is wrong (e.g. a missing permission).
import type { CheckRunRequest, GitHubApi, IssueComment } from './publish.js';

export type GitHubTarget = { apiUrl: string; repository: string; pullNumber: number; token: string };

/** Test seams: waiting is faked in tests so retries run instantly. */
export type GitHubOptions = { sleep?: (ms: number) => Promise<void>; timeoutMs?: number };

/** A failed GitHub call. `rateLimited` tells a rate limit apart from a missing permission (both can be 403). */
export class GitHubError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly body: string,
    readonly rateLimited = false,
  ) {
    super(`GitHub ${method} ${path} failed (${status}): ${body.slice(0, 500)}`);
    this.name = 'GitHubError';
  }
}

/** 3 tries in all: enough for a blip, short enough that a real outage fails the job in seconds. */
const ATTEMPTS = 3;
/** GitHub can ask for a long wait; longer than this, failing and re-running is better. */
const MAX_WAIT_MS = 60_000;
/** One request; GitHub answers these calls in well under a second when healthy. */
const TIMEOUT_MS = 30_000;

export function gitHubApi(target: GitHubTarget, fetchImpl: typeof fetch = fetch, options: GitHubOptions = {}): GitHubApi {
  const base = `${target.apiUrl}/repos/${target.repository}`;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  async function attempt(method: string, path: string, body: unknown): Promise<Response> {
    return fetchImpl(`${base}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${target.token}`,
        'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    for (let tries = 1; ; tries++) {
      let response: Response;
      try {
        response = await attempt(method, path, body);
      } catch (error) {
        // fetch throws only for network failures and timeouts: worth another try.
        if (tries < ATTEMPTS) {
          await sleep(backoff(tries));
          continue;
        }
        throw error;
      }
      if (response.ok) return response.status === 204 ? undefined : response.json();
      const text = await response.text();
      const limited = isRateLimited(response, text);
      const transient = limited || response.status >= 500;
      if (transient && tries < ATTEMPTS) {
        await sleep(waitFor(response, tries));
        continue;
      }
      throw new GitHubError(method, path, response.status, text, limited);
    }
  }

  return {
    async createCheckRun(request: CheckRunRequest) {
      await call('POST', '/check-runs', request);
    },
    async listComments() {
      // 100 per page, oldest first, until a short page: our comment is usually near the top.
      const all: IssueComment[] = [];
      for (let page = 1; ; page++) {
        const batch = (await call('GET', `/issues/${target.pullNumber}/comments?per_page=100&page=${page}`)) as IssueComment[];
        all.push(...batch);
        if (batch.length < 100) return all;
      }
    },
    async createComment(body: string) {
      const created = (await call('POST', `/issues/${target.pullNumber}/comments`, { body })) as { id: number };
      return created.id;
    },
    async updateComment(id: number, body: string) {
      await call('PATCH', `/issues/comments/${id}`, { body });
    },
    async deleteComment(id: number) {
      await call('DELETE', `/issues/comments/${id}`);
    },
    async pullHeadSha() {
      const pull = (await call('GET', `/pulls/${target.pullNumber}`)) as { head: { sha: string } };
      return pull.head.sha;
    },
  };
}

/**
 * GitHub signals a rate limit with 429, or with 403 plus either `x-ratelimit-remaining: 0`
 * (primary limit) or a "secondary rate limit" message. A plain 403 is a missing permission.
 */
function isRateLimited(response: Response, text: string): boolean {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  return response.headers.get('x-ratelimit-remaining') === '0' || /secondary rate limit/i.test(text);
}

/** GitHub's own `retry-after` (seconds) when given, else exponential backoff; never over a minute. */
function waitFor(response: Response, tries: number): number {
  const retryAfter = Number(response.headers.get('retry-after'));
  const wanted = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(tries);
  return Math.min(wanted, MAX_WAIT_MS);
}

/** 1 s, then 2 s. */
function backoff(tries: number): number {
  return 1000 * 2 ** (tries - 1);
}
