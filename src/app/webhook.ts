// Webhook input: the signature check, and turning a GitHub event into one thing for the App to do.
// Takes: the raw body, headers and the shared secret. Returns: verified or not; then an Action.
// Parsing is pure and strict: anything unexpected is ignored with a reason, never half-handled.
import { createHmac, timingSafeEqual } from 'node:crypto';

/** HMAC-SHA256 of the exact bytes received, compared in constant time (GitHub's `X-Hub-Signature-256`). */
export function verifySignature(secret: string, rawBody: Buffer, header: string | undefined): boolean {
  if (header === undefined || !header.startsWith('sha256=')) return false;
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export type Analyze = {
  kind: 'analyze';
  installationId: number;
  repoId: number;
  repo: string;
  pr: number;
  baseSha: string;
  headSha: string;
  trigger: 'pull_request' | 'rerun';
};

export type Action =
  | Analyze
  | { kind: 'close'; installationId: number; repoId: number; pr: number }
  | { kind: 'uninstall'; installationId: number }
  | { kind: 'install'; installationId: number }
  | { kind: 'repos-removed'; installationId: number; repoIds: number[] }
  | { kind: 'ignore'; reason: string };

/** The PR actions that change what there is to analyze. */
const ANALYZED = new Set(['opened', 'synchronize', 'reopened', 'ready_for_review']);
const SHA = /^[0-9a-f]{40}$/;

type Payload = Record<string, unknown>;

export function parseEvent(event: string | undefined, payload: Payload): Action {
  const installationId = numberAt(payload, ['installation', 'id']);
  if (installationId === undefined) return { kind: 'ignore', reason: 'no installation id' };
  const action = typeof payload.action === 'string' ? payload.action : '';

  if (event === 'installation') {
    if (action === 'deleted') return { kind: 'uninstall', installationId };
    if (action === 'created' || action === 'unsuspend') return { kind: 'install', installationId };
    if (action === 'suspend') return { kind: 'uninstall', installationId };
    return { kind: 'ignore', reason: `installation ${action}` };
  }
  if (event === 'installation_repositories' && action === 'removed') {
    const removed = Array.isArray(payload.repositories_removed) ? payload.repositories_removed : [];
    const repoIds = removed.map((repo) => numberAt(repo as Payload, ['id'])).filter((id): id is number => id !== undefined);
    return { kind: 'repos-removed', installationId, repoIds };
  }

  const repoId = numberAt(payload, ['repository', 'id']);
  const repo = stringAt(payload, ['repository', 'full_name']);
  if (repoId === undefined || repo === undefined || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { kind: 'ignore', reason: 'no valid repository' };

  if (event === 'pull_request') {
    const pr = numberAt(payload, ['pull_request', 'number']);
    if (pr === undefined) return { kind: 'ignore', reason: 'no pull request number' };
    if (action === 'closed') return { kind: 'close', installationId, repoId, pr };
    if (!ANALYZED.has(action)) return { kind: 'ignore', reason: `pull_request ${action}` };
    const baseSha = stringAt(payload, ['pull_request', 'base', 'sha']);
    const headSha = stringAt(payload, ['pull_request', 'head', 'sha']);
    if (!baseSha || !headSha || !SHA.test(baseSha) || !SHA.test(headSha)) return { kind: 'ignore', reason: 'pull request without valid SHAs' };
    return { kind: 'analyze', installationId, repoId, repo, pr, baseSha, headSha, trigger: 'pull_request' };
  }

  // "Re-run" on DiffWatch's Check Run (or the whole suite): analyze that head again, for its PR.
  if ((event === 'check_run' || event === 'check_suite') && action === 'rerequested') {
    const holder = event === 'check_run' ? (payload.check_run as Payload | undefined) : (payload.check_suite as Payload | undefined);
    if (event === 'check_run' && stringAt(payload, ['check_run', 'name']) !== 'DiffWatch') return { kind: 'ignore', reason: 'another check' };
    const pulls = Array.isArray(holder?.pull_requests) ? (holder.pull_requests as Payload[]) : [];
    const pull = pulls[0];
    const pr = pull === undefined ? undefined : numberAt(pull, ['number']);
    const baseSha = pull === undefined ? undefined : stringAt(pull, ['base', 'sha']);
    const headSha = pull === undefined ? undefined : stringAt(pull, ['head', 'sha']);
    if (pr === undefined || !baseSha || !headSha || !SHA.test(baseSha) || !SHA.test(headSha)) {
      // GitHub leaves pull_requests empty for a PR from a fork; the next push analyzes it again.
      return { kind: 'ignore', reason: 're-run without a pull request in this repository' };
    }
    return { kind: 'analyze', installationId, repoId, repo, pr, baseSha, headSha, trigger: 'rerun' };
  }
  return { kind: 'ignore', reason: `event ${event ?? '(none)'} ${action}`.trim() };
}

function at(value: unknown, path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Payload)[key];
  }
  return current;
}

function numberAt(value: unknown, path: string[]): number | undefined {
  const found = at(value, path);
  return typeof found === 'number' && Number.isSafeInteger(found) && found > 0 ? found : undefined;
}

function stringAt(value: unknown, path: string[]): string | undefined {
  const found = at(value, path);
  return typeof found === 'string' ? found : undefined;
}
