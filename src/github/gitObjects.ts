// Git's object format, written directly: blob, tree and commit objects as loose files in a bare repo.
// Takes: contents and tree entries. Returns: object SHAs, the same ones git and GitHub compute.
// Used to rebuild a commit's exact trees from GitHub API data (decision #74): equal SHAs prove equal content.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

export type ObjectType = 'blob' | 'tree' | 'commit';

/** "<type> <size>\0<content>", hashed with SHA-1: git's object id. */
export function objectSha(type: ObjectType, content: Buffer): string {
  return createHash('sha1').update(`${type} ${content.length}\0`).update(content).digest('hex');
}

/** Writes the object unless it is there already (objects are immutable, so a present one is right). */
export function writeObject(gitDir: string, type: ObjectType, content: Buffer): string {
  const sha = objectSha(type, content);
  const path = objectPath(gitDir, sha);
  if (existsSync(path)) return sha;
  mkdirSync(join(gitDir, 'objects', sha.slice(0, 2)), { recursive: true });
  // Write then rename: a crash never leaves a half-written object under its final name.
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, deflateSync(Buffer.concat([Buffer.from(`${type} ${content.length}\0`), content])));
  renameSync(temp, path);
  return sha;
}

export function hasObject(gitDir: string, sha: string): boolean {
  return existsSync(objectPath(gitDir, sha));
}

function objectPath(gitDir: string, sha: string): string {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`not an object id: ${sha}`);
  return join(gitDir, 'objects', sha.slice(0, 2), sha.slice(2));
}

export type TreeFile = { path: string; mode: string; sha: string };

/**
 * Writes every tree object for a list of files and returns the root tree's SHA. The blobs need
 * not exist (as with `git mktree --missing`): only the files the analysis reads are stored.
 * Entries are sorted the way git sorts them: a folder compares as its name plus "/".
 */
export function writeTrees(gitDir: string, files: TreeFile[]): string {
  type Folder = { files: Map<string, { mode: string; sha: string }>; folders: Map<string, Folder> };
  const root: Folder = { files: new Map(), folders: new Map() };
  for (const file of files) {
    const parts = file.path.split('/');
    let folder = root;
    for (const part of parts.slice(0, -1)) {
      let next = folder.folders.get(part);
      if (next === undefined) {
        next = { files: new Map(), folders: new Map() };
        folder.folders.set(part, next);
      }
      folder = next;
    }
    folder.files.set(parts.at(-1)!, { mode: file.mode, sha: file.sha });
  }
  const write = (folder: Folder): string => {
    const entries = [
      ...[...folder.files].map(([name, entry]) => ({ name, key: name, mode: entry.mode, sha: entry.sha })),
      ...[...folder.folders].map(([name, sub]) => ({ name, key: `${name}/`, mode: '40000', sha: write(sub) })),
    ];
    // Byte order, like git (not localeCompare).
    entries.sort((a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)));
    const content = Buffer.concat(
      entries.map((entry) => Buffer.concat([Buffer.from(`${normalMode(entry.mode)} ${entry.name}\0`), Buffer.from(entry.sha, 'hex')])),
    );
    return writeObject(gitDir, 'tree', content);
  };
  return write(root);
}

/** The API writes "040000" for folders; inside a tree object git writes "40000". */
function normalMode(mode: string): string {
  return mode === '040000' ? '40000' : mode;
}

/**
 * A commit with a fixed author and date, so the same tree always gives the same commit: the
 * analysis output is then the same on every run. The message names the real commit it stands for.
 */
export function writeCommit(gitDir: string, tree: string, realSha: string): string {
  const who = 'DiffWatch <diffwatch@invalid> 0 +0000';
  const content = Buffer.from(`tree ${tree}\nauthor ${who}\ncommitter ${who}\n\nsnapshot of ${realSha}\n`);
  return writeObject(gitDir, 'commit', content);
}
