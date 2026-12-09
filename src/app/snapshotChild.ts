// The process each App snapshot is built in (security review M2): reads one request as JSON on
// stdin (with the repository-scoped installation token), builds the snapshot, writes the result or
// the error as JSON on stdout, exits. Tar parsing, hashing and object writing happen here, so a large
// or hostile pull request can slow only this process, which the App can kill at any moment.
import { restClient } from '../github/rest.js';
import { buildApiSnapshot } from '../github/snapshot.js';
import type { SnapshotRequest } from './snapshotRunner.js';

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', async () => {
  try {
    const request = JSON.parse(input) as SnapshotRequest;
    const client = restClient(request.apiUrl, request.token, fetch);
    const snapshot = await buildApiSnapshot(client, request.repository, request.base, request.head, request.gitDir, request.limits);
    process.stdout.write(JSON.stringify({ snapshot }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: describeError(error) }));
  }
});

/** Enough of the error for the App to treat it exactly as if it had been thrown in-process. */
function describeError(error: unknown) {
  if (error instanceof Error && error.name === 'SnapshotError') {
    return { kind: 'snapshot', message: error.message, reason: (error as Error & { reason: string }).reason };
  }
  if (error instanceof Error && error.name === 'GitHubError') {
    const e = error as Error & { method: string; path: string; status: number; body: string; rateLimited: boolean; retryAt?: number };
    return { kind: 'github', method: e.method, path: e.path, status: e.status, body: e.body, rateLimited: e.rateLimited, retryAt: e.retryAt };
  }
  return { kind: 'other', message: error instanceof Error ? error.message : String(error) };
}
