// Equivalence tests for the GitHub API snapshot reader (decision #74): for every fixture change,
// the report from a snapshot rebuilt through the REST API must equal the report from local git.
// The API is faked in-process from the fixture repo itself, answering as GitHub does.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { analyze } from '../src/analyze.js';
import { restClient } from '../src/github/rest.js';
import { buildApiSnapshot, SnapshotError, type SnapshotLimits } from '../src/github/snapshot.js';
import { DEFAULT_SNAPSHOT_LIMITS } from '../src/github/snapshot.js';
import type { Report } from '../src/types.js';

const repo = inject('fixtureRepo');
const work = mkdtempSync(join(tmpdir(), 'dw-api-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const git = (args: string[]) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 2 ** 28 });

/**
 * The five GitHub endpoints the reader calls, answered from a local repo. `tamper` changes one
 * response, to check that the reader notices; `calls` records every path asked for.
 */
function fakeGitHub(options: { tamper?: (path: string, body: Buffer) => Buffer } = {}) {
  const calls: string[] = [];
  const answer = (path: string): Buffer => {
    let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/repos\/o\/r\/compare\/(\w+)\.\.\.(\w+)$/))) {
      const sha = git(['merge-base', m[1]!, m[2]!]).toString().trim();
      return Buffer.from(JSON.stringify({ merge_base_commit: { sha } }));
    }
    if ((m = path.match(/^\/repos\/o\/r\/git\/commits\/(\w+)$/))) {
      return Buffer.from(JSON.stringify({ tree: { sha: git(['rev-parse', `${m[1]}^{tree}`]).toString().trim() } }));
    }
    if ((m = path.match(/^\/repos\/o\/r\/git\/trees\/(\w+)\?recursive=1$/))) {
      const tree = git(['ls-tree', '-r', '-t', '-l', '-z', m[1]!]).toString('utf8').split('\0').filter(Boolean).map((line) => {
        const [meta, entryPath] = line.split('\t') as [string, string];
        const [mode, type, sha, size] = meta.trim().split(/\s+/) as [string, string, string, string];
        return { path: entryPath, mode, type, sha, ...(type === 'blob' ? { size: Number(size) } : {}) };
      });
      return Buffer.from(JSON.stringify({ tree, truncated: false }));
    }
    if ((m = path.match(/^\/repos\/o\/r\/tarball\/(\w+)$/))) {
      return git(['archive', '--format=tar.gz', `--prefix=o-r-${m[1]!.slice(0, 7)}/`, m[1]!]);
    }
    if ((m = path.match(/^\/repos\/o\/r\/git\/blobs\/(\w+)$/))) return git(['cat-file', 'blob', m[1]!]);
    throw new Error(`unexpected request ${path}`);
  };
  const fetchImpl = (async (url: string | URL) => {
    const path = String(url).replace('https://api.test', '');
    calls.push(path);
    const body = options.tamper ? options.tamper(path, answer(path)) : answer(path);
    return new Response(new Uint8Array(body), { status: 200 });
  }) as typeof fetch;
  return { client: restClient('https://api.test', 'test-token', fetchImpl, { sleep: async () => {} }), calls };
}

/** The local report with the API snapshot's commits written as the real ones, as the App does. */
async function viaApi(base: string, head: string, limits: SnapshotLimits = DEFAULT_SNAPSHOT_LIMITS, store = join(work, `store-${base}-${head}`)) {
  const { client, calls } = fakeGitHub();
  const baseSha = git(['rev-parse', base]).toString().trim();
  const headSha = git(['rev-parse', head]).toString().trim();
  const snapshot = await buildApiSnapshot(client, 'o/r', baseSha, headSha, store, limits);
  const report = analyze({ repo: snapshot.gitDir, base: snapshot.base.local, head: snapshot.head.local });
  return { report: { ...report, base: { ref: base, sha: snapshot.base.real }, head: { ref: head, sha: snapshot.head.real } }, calls, snapshot };
}

const cases = readdirSync(resolve(import.meta.dirname, '../fixtures/expected'))
  .filter((file) => file.endsWith('.json'))
  .map((file) => JSON.parse(readFileSync(resolve(import.meta.dirname, '../fixtures/expected', file), 'utf8')) as Report)
  .map((expected) => [expected.head.ref, expected.base.ref] as const);

describe('API snapshot reports equal local-git reports', () => {
  // Threshold 0: every snapshot is read from tarballs (the fixture is too small to reach the default).
  const viaTarball = { ...DEFAULT_SNAPSHOT_LIMITS, blobsBeforeTarball: 0 };
  it.each(cases)('%s', async (head, base) => {
    const local = analyze({ repo, base, head });
    const { report, calls } = await viaApi(base, head, viaTarball);
    expect(calls.filter((path) => path.includes('/tarball/'))).toHaveLength(2);
    expect(calls.filter((path) => path.includes('/git/blobs/'))).toEqual([]);
    expect(report).toEqual(local);
  });
});

describe('API snapshot reader', () => {
  it('compares against the merge base, as the Action does', async () => {
    // head-of-other-branch vs a change tag: the merge base is `base`, not the given commit.
    const { snapshot } = await viaApi('return-type', 'rename-export');
    expect(snapshot.base.real).toBe(git(['merge-base', 'return-type', 'rename-export']).toString().trim());
  });

  it('a second snapshot of the same commits reuses stored blobs: no download at all', async () => {
    const store = join(work, 'shared-store');
    const viaTarball = { ...DEFAULT_SNAPSHOT_LIMITS, blobsBeforeTarball: 0 };
    await viaApi('base', 'return-type', viaTarball, store);
    const { calls } = await viaApi('base', 'return-type', viaTarball, store);
    expect(calls.filter((path) => path.includes('/tarball/') || path.includes('/git/blobs/'))).toEqual([]);
  });

  it('with tarballs off (threshold above the file count), every blob comes from the blob endpoint, verified', async () => {
    const limits = { ...DEFAULT_SNAPSHOT_LIMITS, blobsBeforeTarball: 1_000_000 };
    const { report, calls } = await viaApi('base', 'return-type', limits, join(work, 'blob-only'));
    expect(calls.some((path) => path.includes('/git/blobs/'))).toBe(true);
    expect(report).toEqual(analyze({ repo, base: 'base', head: 'return-type' }));
  });

  it('refuses a blob whose content does not hash to its SHA', async () => {
    const { client } = fakeGitHub({ tamper: (path, body) => (path.includes('/git/blobs/') ? Buffer.concat([body, Buffer.from('// injected\n')]) : body) });
    const sha = (ref: string) => git(['rev-parse', ref]).toString().trim();
    const limits = { ...DEFAULT_SNAPSHOT_LIMITS, blobsBeforeTarball: 1_000_000 };
    await expect(buildApiSnapshot(client, 'o/r', sha('base'), sha('return-type'), join(work, 'tampered'), limits)).rejects.toThrow(SnapshotError);
  });

  it('refuses a tree whose listing was altered: the rebuilt root does not match', async () => {
    const { client } = fakeGitHub({
      tamper: (path, body) => {
        if (!path.includes('/git/trees/')) return body;
        const tree = JSON.parse(body.toString()) as { tree: { path: string }[] };
        tree.tree = tree.tree.filter((entry) => !entry.path.endsWith('math.ts')); // a file hidden
        return Buffer.from(JSON.stringify(tree));
      },
    });
    const sha = (ref: string) => git(['rev-parse', ref]).toString().trim();
    await expect(buildApiSnapshot(client, 'o/r', sha('base'), sha('return-type'), join(work, 'hidden'))).rejects.toThrow(/not GitHub's/);
  });

  it('a total download budget is checked against the listed sizes before any blob is fetched (M2)', async () => {
    const { client, calls } = fakeGitHub();
    const sha = (ref: string) => git(['rev-parse', ref]).toString().trim();
    const limits = { ...DEFAULT_SNAPSHOT_LIMITS, blobsBeforeTarball: 1_000_000, maxTotalBytes: 100 };
    await expect(buildApiSnapshot(client, 'o/r', sha('base'), sha('return-type'), join(work, 'budget'), limits)).rejects.toThrow(/download budget/);
    expect(calls.some((path) => path.includes('/git/blobs/'))).toBe(false);
  });

  it('a deadline stops a slow snapshot between requests (M2)', async () => {
    const { client } = fakeGitHub();
    const sha = (ref: string) => git(['rev-parse', ref]).toString().trim();
    let clock = 0;
    const limits = { ...DEFAULT_SNAPSHOT_LIMITS, deadlineMs: 1_000 };
    const run = buildApiSnapshot(client, 'o/r', sha('base'), sha('return-type'), join(work, 'deadline'), limits, { now: () => (clock += 600) });
    await expect(run).rejects.toMatchObject({ name: 'SnapshotError', reason: 'timeout' });
  });

  it('a cancelled job stops downloading at the next request (M2)', async () => {
    const { client, calls } = fakeGitHub();
    const sha = (ref: string) => git(['rev-parse', ref]).toString().trim();
    let checks = 0;
    const stop = () => {
      if (++checks > 2) throw new Error('cancelled');
    };
    await expect(buildApiSnapshot(client, 'o/r', sha('base'), sha('return-type'), join(work, 'cancel'), DEFAULT_SNAPSHOT_LIMITS, { shouldStop: stop })).rejects.toThrow('cancelled');
    expect(calls.length).toBe(2);
  });

  it('too many single-blob requests: refused with a reason, not partly read', async () => {
    const limits = { ...DEFAULT_SNAPSHOT_LIMITS, blobsBeforeTarball: 1_000_000, maxBlobRequests: 2 };
    await expect(viaApi('base', 'return-type', limits, join(work, 'few-requests'))).rejects.toThrow(/request each/);
  });
});
