// Tests for github/gitObjects.ts and github/tar.ts against real git: the SHAs and trees DiffWatch
// writes must be exactly git's, and a `git archive` tarball (what GitHub serves) must read back whole.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasObject, objectSha, writeCommit, writeObject, writeTrees } from '../src/github/gitObjects.js';
import { readTarGz } from '../src/github/tar.js';

let work: string;
let repo: string;
const git = (dir: string, args: string[], input?: string | Buffer) => execFileSync('git', ['-C', dir, ...args], { input, maxBuffer: 2 ** 28 });

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'dw-objects-'));
  repo = join(work, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '-q']);
  const long = `${'deep/'.repeat(25)}${'x'.repeat(120)}.ts`; // over 100 bytes: needs a pax header
  const files: Record<string, string> = {
    'src/a.ts': 'export const a = 1;\n',
    'src/b-c.ts': 'export const b = 2;\n',
    'src/b/index.ts': "export * from './x';\n", // "b" folder vs "b-c.ts": git's byte-order sorting
    'src/b/x.ts': 'export const x = 3;\n',
    'ünïcode.ts': 'export const u = 4;\n',
    [long]: 'export const deep = 5;\n',
    'empty.ts': '',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  writeFileSync(join(repo, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
  symlinkSync('src/a.ts', join(repo, 'link.ts'));
  git(repo, ['add', '-A']);
  git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one']);
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Every blob at HEAD: mode, sha, path. */
function lsTree(): { mode: string; sha: string; path: string }[] {
  return git(repo, ['-c', 'core.quotepath=off', 'ls-tree', '-r', '-z', 'HEAD']).toString('utf8').split('\0').filter(Boolean).map((line) => {
    const [meta, path] = line.split('\t') as [string, string];
    const [mode, , sha] = meta.split(' ') as [string, string, string];
    return { mode, sha, path };
  });
}

describe('git objects', () => {
  it('blob SHAs match git hash-object', () => {
    for (const text of ['', 'hello\n', 'ünïcode\n']) {
      const expected = git(repo, ['hash-object', '--stdin'], text).toString().trim();
      expect(objectSha('blob', Buffer.from(text))).toBe(expected);
    }
  });

  it("rebuilds the exact root tree from the file list, with no blob present", () => {
    const store = join(work, 'store.git');
    git(work, ['init', '-q', '--bare', store]);
    const root = writeTrees(store, lsTree());
    expect(root).toBe(git(repo, ['rev-parse', 'HEAD^{tree}']).toString().trim());
    // git itself can read the trees DiffWatch wrote.
    const listed = git(store, ['ls-tree', '-r', '--name-only', root]).toString().split('\n').filter(Boolean);
    expect(listed).toHaveLength(lsTree().length);
  });

  it('a written blob is readable by git, and the commit is deterministic', () => {
    const store = join(work, 'store2.git');
    git(work, ['init', '-q', '--bare', store]);
    const sha = writeObject(store, 'blob', Buffer.from('export const a = 1;\n'));
    expect(hasObject(store, sha)).toBe(true);
    expect(git(store, ['cat-file', '-p', sha]).toString()).toBe('export const a = 1;\n');
    const tree = writeTrees(store, [{ path: 'src/a.ts', mode: '100644', sha }]);
    const first = writeCommit(store, tree, 'f'.repeat(40));
    expect(writeCommit(store, tree, 'f'.repeat(40))).toBe(first);
    expect(git(store, ['rev-parse', `${first}^{tree}`]).toString().trim()).toBe(tree);
  });

  it('refuses something that is not an object id', () => {
    expect(() => hasObject(work, '../../etc/passwd')).toThrow(/not an object id/);
  });
});

describe('readTarGz', () => {
  it('reads every file of a git archive tarball, whose blob SHAs match the tree', () => {
    const archive = git(repo, ['archive', '--format=tar.gz', '--prefix=owner-repo-abc1234/', 'HEAD']);
    const entries = readTarGz(archive, () => true, 2 ** 26);
    for (const file of lsTree()) {
      const entry = entries.get(file.path);
      expect(entry, file.path).toBeDefined();
      expect(objectSha('blob', entry!.data), file.path).toBe(file.sha);
    }
    expect(entries.get('link.ts')).toEqual({ kind: 'symlink', data: Buffer.from('src/a.ts') });
  });

  it('keeps only wanted paths, and refuses an archive that unpacks past the cap', () => {
    const archive = git(repo, ['archive', '--format=tar.gz', '--prefix=p/', 'HEAD']);
    expect([...readTarGz(archive, (path) => path.startsWith('src/'), 2 ** 26).keys()].sort()).toEqual(['src/a.ts', 'src/b-c.ts', 'src/b/index.ts', 'src/b/x.ts']);
    expect(() => readTarGz(archive, () => true, 1024)).toThrow();
  });
});
