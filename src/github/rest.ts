// One GitHub REST client for the Action, the App and the API snapshot reader, on Node's built-in fetch.
// Takes: API URL, a token (or a function that returns one) and test seams. Returns: JSON calls with
// bounded retries (decision #56), and binary downloads with a byte cap. Errors are GitHubErrors.

/** A failed GitHub call. `rateLimited` tells a rate limit apart from a missing permission (both can be 403). */
export class GitHubError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly body: string,
    readonly rateLimited = false,
    /** When GitHub said the limit resets (ms since epoch), if it did. The App's queue waits until then. */
    readonly retryAt?: number,
  ) {
    super(`GitHub ${method} ${path} failed (${status}): ${body.slice(0, 500)}`);
    this.name = 'GitHubError';
  }
}

/** A download larger than the cap: the caller reports an incomplete analysis instead of reading it. */
export class TooLarge extends Error {
  constructor(readonly path: string, readonly limitBytes: number) {
    super(`GitHub GET ${path}: more than ${limitBytes} bytes`);
    this.name = 'TooLarge';
  }
}

/** Test seams: waiting is faked in tests so retries run instantly. */
export type RestOptions = { sleep?: (ms: number) => Promise<void>; timeoutMs?: number };

export type RestClient = {
  /**
   * JSON in, JSON out. 204 gives undefined. `idempotent: false` is for a call that must not happen
   * twice: after a timeout, a network failure or a 5xx GitHub may already have done it, so only a
   * rate limit (refused before any work) is retried, and the caller checks before trying again.
   */
  json(method: string, path: string, body?: unknown, options?: { idempotent?: boolean }): Promise<unknown>;
  /** A GET whose body is bytes (a tarball, a raw blob), refused past `maxBytes`. */
  bytes(path: string, accept: string, maxBytes: number): Promise<Buffer>;
};

/** 3 tries in all: enough for a blip, short enough that a real outage fails the job in seconds. */
const ATTEMPTS = 3;
/** GitHub can ask for a long wait; longer than this, failing and re-running is better. */
const MAX_WAIT_MS = 60_000;
/** One request; GitHub answers these calls in well under a second when healthy. Downloads get longer. */
const TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * `token` may be a function: the App's installation tokens expire after an hour, so each request
 * asks for a current one. Tokens are only ever put in the Authorization header, never in a URL.
 */
export function restClient(
  apiUrl: string,
  token: string | (() => Promise<string>),
  fetchImpl: typeof fetch = fetch,
  options: RestOptions = {},
): RestClient {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const currentToken = typeof token === 'string' ? async () => token : token;

  async function send(method: string, path: string, accept: string, body: unknown, timeout: number, idempotent = true): Promise<Response> {
    for (let tries = 1; ; tries++) {
      let response: Response;
      try {
        response = await fetchImpl(`${apiUrl}${path}`, {
          method,
          headers: {
            accept,
            authorization: `Bearer ${await currentToken()}`,
            'x-github-api-version': '2022-11-28',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(timeout),
        });
      } catch (error) {
        // fetch throws only for network failures and timeouts: worth another try, if repeating is safe.
        if (idempotent && tries < ATTEMPTS) {
          await sleep(backoff(tries));
          continue;
        }
        throw error;
      }
      if (response.ok) return response;
      const text = await response.text();
      const limited = isRateLimited(response, text);
      const transient = limited || (idempotent && response.status >= 500);
      if (transient && tries < ATTEMPTS) {
        await sleep(waitFor(response, tries));
        continue;
      }
      throw new GitHubError(method, path, response.status, text, limited, limited ? resetAt(response) : undefined);
    }
  }

  return {
    async json(method, path, body, options) {
      const response = await send(method, path, 'application/vnd.github+json', body, timeoutMs, options?.idempotent ?? true);
      return response.status === 204 ? undefined : response.json();
    },
    async bytes(path, accept, maxBytes) {
      const response = await send('GET', path, accept, undefined, DOWNLOAD_TIMEOUT_MS);
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel();
        throw new TooLarge(path, maxBytes);
      }
      // Read in chunks so an undeclared huge body is cut off at the cap, not buffered whole.
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of response.body ?? []) {
        total += chunk.length;
        if (total > maxBytes) throw new TooLarge(path, maxBytes);
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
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

/** `retry-after` (seconds) or `x-ratelimit-reset` (epoch seconds), whichever GitHub sent. */
function resetAt(response: Response): number | undefined {
  const retryAfter = Number(response.headers.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Date.now() + retryAfter * 1000;
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  return Number.isFinite(reset) && reset > 0 ? reset * 1000 : undefined;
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
