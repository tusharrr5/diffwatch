// The GitHub API snapshot reader (decision #74): rebuilds two commits from the REST API in a local
// bare git repo, so the unchanged analysis engine can read them. Takes: a REST client, "owner/repo",
// the PR's base and head SHAs, a store folder. Returns: local commit SHAs standing for the real ones.
// Every blob and tree is re-hashed: the rebuilt root tree must equal GitHub's, or nothing is analyzed.
import { execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { existsSync, mkdirSync } from 'node:fs';
import { posix } from 'node:path';
import { isCodeFile } from '../git/categorize.js';
import { hasObject, objectSha, writeCommit, writeObject, writeTrees, type TreeFile } from './gitObjects.js';
import type { RestClient } from './rest.js';
import { readTar } from './tar.js';

const gunzipAsync = promisify(gunzip);

export type SnapshotLimits = {
  /** A compressed tarball larger than this is not downloaded. */
  maxTarballBytes: number;
  /** ...nor unpacked past this. */
  maxUnpackedBytes: number;
  /** Blobs fetched one by one when the tarball lacks them (export-ignore) or doesn't match. */
  maxBlobRequests: number;
  /** Above this many missing blobs a tarball is cheaper than one request per blob. */
  blobsBeforeTarball: number;
  /** All bytes downloaded for one snapshot (tarballs and blobs), checked before and while fetching. */
  maxTotalBytes?: number;
  /** The whole snapshot, checked between requests. */
  deadlineMs?: number;
};

export type SnapshotOptions = {
  /** Called between requests; throws to stop (the App's cancelled or superseded job). */
  shouldStop?: () => void;
  now?: () => number;
};

export const DEFAULT_SNAPSHOT_LIMITS: SnapshotLimits = {
  maxTarballBytes: 100 * 1024 * 1024,
  maxUnpackedBytes: 600 * 1024 * 1024,
  maxBlobRequests: 2000,
  blobsBeforeTarball: 50,
  maxTotalBytes: 400 * 1024 * 1024,
  deadlineMs: 180_000,
};

/** Why a snapshot could not be built; the App reports it instead of a misleading analysis. */
export class SnapshotError extends Error {
  constructor(message: string, readonly reason: 'too-large' | 'integrity' | 'truncated-tree' | 'timeout') {
    super(message);
    this.name = 'SnapshotError';
  }
}

export type ApiSnapshot = {
  gitDir: string;
  /** The merge base of the PR's base and head, like GitHub's "Files changed" tab (and the Action). */
  base: { real: string; local: string };
  head: { real: string; local: string };
  /** API requests made, for logs and rate-limit accounting. */
  requests: number;
};

type TreeEntry = { path: string; mode: string; type: 'blob' | 'tree' | 'commit'; sha: string; size?: number };

/**
 * What the analysis may read, besides the changed files: code, JSON (package.json, tsconfig) and
 * YAML (.diffwatch.yml). Anything else is listed in the tree but its content isn't stored.
 */
function isAnalysisInput(path: string): boolean {
  if (path.split('/').includes('node_modules')) return false;
  return isCodeFile(path) || path.endsWith('.json') || path.endsWith('.yml') || path.endsWith('.yaml');
}

export async function buildApiSnapshot(
  client: RestClient,
  repository: string,
  prBase: string,
  prHead: string,
  gitDir: string,
  limits: SnapshotLimits = DEFAULT_SNAPSHOT_LIMITS,
  options: SnapshotOptions = {},
): Promise<ApiSnapshot> {
  // A PR controls what has to be downloaded (export-ignore, huge files): every request is checked
  // against a deadline, a stop signal and one byte budget, so no PR can hold a worker or fill the disk.
  const now = options.now ?? Date.now;
  const started = now();
  const deadlineMs = limits.deadlineMs ?? DEFAULT_SNAPSHOT_LIMITS.deadlineMs!;
  const maxTotalBytes = limits.maxTotalBytes ?? DEFAULT_SNAPSHOT_LIMITS.maxTotalBytes!;
  let downloaded = 0;
  const checkpoint = () => {
    options.shouldStop?.();
    if (now() - started > deadlineMs) throw new SnapshotError(`reading the pull request took longer than ${Math.round(deadlineMs / 1000)} s`, 'timeout');
  };
  const spend = (bytes: number) => {
    downloaded += bytes;
    if (downloaded > maxTotalBytes) throw new SnapshotError(`more than the download budget of ${Math.round(maxTotalBytes / 1024 / 1024)} MB`, 'too-large');
  };
  let requests = 0;
  const api = async (path: string) => {
    checkpoint();
    requests++;
    return client.json('GET', `/repos/${repository}${path}`);
  };
  initStore(gitDir);

  const compare = (await api(`/compare/${prBase}...${prHead}`)) as { merge_base_commit: { sha: string } };
  const base = compare.merge_base_commit.sha;
  const trees = new Map<string, { root: string; entries: TreeEntry[] }>();
  for (const sha of [base, prHead]) {
    const commit = (await api(`/git/commits/${sha}`)) as { tree: { sha: string } };
    const tree = (await api(`/git/trees/${commit.tree.sha}?recursive=1`)) as { tree: TreeEntry[]; truncated: boolean };
    if (tree.truncated) throw new SnapshotError(`the file list of ${sha.slice(0, 7)} is too long for the GitHub API (truncated)`, 'truncated-tree');
    trees.set(sha, { root: commit.tree.sha, entries: tree.tree });
  }

  // Changed files are stored whatever their type, so the diff of each one is exact.
  const changed = changedBlobs(trees.get(base)!.entries, trees.get(prHead)!.entries);
  for (const sha of [base, prHead]) {
    const wanted = trees.get(sha)!.entries.filter((e) => e.type === 'blob' && (isAnalysisInput(e.path) || changed.has(e.sha)));
    const missing = wanted.filter((e) => !hasObject(gitDir, e.sha));
    if (missing.length > limits.blobsBeforeTarball) {
      checkpoint();
      requests += await storeFromTarball(client, repository, sha, missing, gitDir, limits, spend);
    }
    const stillMissing = missing.filter((e) => !hasObject(gitDir, e.sha));
    if (stillMissing.length > limits.maxBlobRequests) {
      throw new SnapshotError(`${stillMissing.length} files would need one request each (limit ${limits.maxBlobRequests})`, 'too-large');
    }
    // The tree lists each blob's size: refuse before downloading rather than part-way through.
    const listed = stillMissing.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
    if (downloaded + listed > maxTotalBytes) {
      throw new SnapshotError(`${Math.round(listed / 1024 / 1024)} MB of files would exceed the download budget of ${Math.round(maxTotalBytes / 1024 / 1024)} MB`, 'too-large');
    }
    for (const entry of stillMissing) {
      checkpoint();
      requests++;
      const raw = await client.bytes(`/repos/${repository}/git/blobs/${entry.sha}`, 'application/vnd.github.raw+json', limits.maxUnpackedBytes);
      spend(raw.length);
      storeBlob(gitDir, entry, raw);
    }
  }

  const local = (sha: string) => {
    const { root, entries } = trees.get(sha)!;
    const files: TreeFile[] = entries.filter((e) => e.type !== 'tree').map((e) => ({ path: e.path, mode: e.mode, sha: e.sha }));
    const rebuilt = writeTrees(gitDir, files);
    if (rebuilt !== root) throw new SnapshotError(`rebuilt tree ${rebuilt.slice(0, 7)} is not GitHub's ${root.slice(0, 7)} for ${sha.slice(0, 7)}`, 'integrity');
    return writeCommit(gitDir, rebuilt, sha);
  };
  return { gitDir, base: { real: base, local: local(base) }, head: { real: prHead, local: local(prHead) }, requests };
}

function initStore(gitDir: string): void {
  if (existsSync(posix.join(gitDir, 'objects'))) return;
  mkdirSync(gitDir, { recursive: true });
  // Our own empty store, never the analyzed repo: nothing of the repo is checked out or run.
  execFileSync('git', ['init', '-q', '--bare', gitDir], { stdio: 'ignore' });
}

/** Blob SHAs present on only one side, or at another path: the files whose diff is needed. */
function changedBlobs(before: TreeEntry[], after: TreeEntry[]): Set<string> {
  const key = (e: TreeEntry) => `${e.path}\0${e.mode}\0${e.sha}`;
  const beforeKeys = new Set(before.map(key));
  const afterKeys = new Set(after.map(key));
  const changed = new Set<string>();
  for (const e of before) if (e.type === 'blob' && !afterKeys.has(key(e))) changed.add(e.sha);
  for (const e of after) if (e.type === 'blob' && !beforeKeys.has(key(e))) changed.add(e.sha);
  return changed;
}

/** One tarball for the commit; only wanted files whose content hashes to the tree's SHA are kept. */
async function storeFromTarball(client: RestClient, repository: string, sha: string, missing: TreeEntry[], gitDir: string, limits: SnapshotLimits, spend: (bytes: number) => void): Promise<number> {
  const byPath = new Map(missing.map((e) => [e.path, e]));
  let archive: Buffer;
  try {
    archive = await client.bytes(`/repos/${repository}/tarball/${sha}`, 'application/vnd.github+json', limits.maxTarballBytes);
  } catch (error) {
    if (error instanceof Error && error.name === 'TooLarge') throw new SnapshotError(error.message, 'too-large');
    throw error;
  }
  spend(archive.length);
  let entries;
  try {
    // Asynchronous: zlib unzips on the thread pool, so a big tarball doesn't stall webhooks and probes.
    const tar = await gunzipAsync(archive, { maxOutputLength: limits.maxUnpackedBytes });
    entries = readTar(tar, (path) => byPath.has(path));
  } catch (error) {
    throw new SnapshotError(`the tarball of ${sha.slice(0, 7)} could not be unpacked within the limit: ${String(error)}`, 'too-large');
  }
  for (const [path, entry] of entries) {
    const tree = byPath.get(path)!;
    // export-subst or a line-ending filter can change content: then the per-blob request fetches it.
    if (objectSha('blob', entry.data) === tree.sha) writeObject(gitDir, 'blob', entry.data);
  }
  return 1;
}

function storeBlob(gitDir: string, entry: TreeEntry, raw: Buffer): void {
  if (objectSha('blob', raw) !== entry.sha) {
    throw new SnapshotError(`blob for ${entry.path} does not hash to ${entry.sha.slice(0, 7)}`, 'integrity');
  }
  writeObject(gitDir, 'blob', raw);
}
