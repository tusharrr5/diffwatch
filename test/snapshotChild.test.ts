// Tests for running the API snapshot in a child process (security review M2): the server's event
// loop stays free while a snapshot is parsed and hashed, and a deadline, a cancellation or a memory
// limit stops it even in the middle of CPU work, leaving no half-written object behind.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Cancelled } from '../src/app/runner.js';
import { runSnapshot, type SnapshotRequest } from '../src/app/snapshotRunner.js';
import { GitHubError } from '../src/github/rest.js';
import { SnapshotError } from '../src/github/snapshot.js';

const work = mkdtempSync(join(tmpdir(), 'dw-snapchild-'));

/** A child script; it reads the request from stdin like the real one, then does `body`. */
function child(name: string, body: string): string {
  const path = join(work, `${name}.mjs`);
  writeFileSync(path, `let input = ''; process.stdin.on('data', (c) => (input += c)); process.stdin.on('end', () => { const request = JSON.parse(input); ${body} });`);
  return path;
}

const request = (gitDir = join(work, 'store.git')): SnapshotRequest => ({ apiUrl: 'http://127.0.0.1:9', token: 'ghs_test', repository: 'o/r', base: 'a'.repeat(40), head: 'b'.repeat(40), gitDir });
const limits = { deadlineMs: 400, maxHeapMb: 256, maxRssMb: 4096, pollMs: 20 };

describe('the snapshot runs in a child process (M2)', () => {
  it('a snapshot stuck in CPU work is stopped at the deadline, and the server keeps answering meanwhile', async () => {
    const spin = child('spin', 'for (;;) {}');
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 10);
    const started = Date.now();
    const error = await runSnapshot(request(), limits, undefined, spin).catch((e: unknown) => e);
    clearInterval(ticker);
    expect(error).toBeInstanceOf(SnapshotError);
    expect((error as SnapshotError).reason).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(3000);
    // A busy loop on the main thread would have allowed no tick at all.
    expect(ticks).toBeGreaterThan(10);
  });

  it('a cancelled job stops the child in the middle of CPU work', async () => {
    const spin = child('spin2', 'for (;;) {}');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const started = Date.now();
    await expect(runSnapshot(request(), { ...limits, deadlineMs: 60_000 }, controller.signal, spin)).rejects.toBeInstanceOf(Cancelled);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('a snapshot that uses more memory than allowed is stopped and refused as too large', async () => {
    const hog = child('hog', 'const keep = []; setInterval(() => keep.push(Buffer.alloc(32 * 1024 * 1024, 1)), 5);');
    const error = await runSnapshot(request(), { ...limits, deadlineMs: 20_000, maxRssMb: 200 }, undefined, hog).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SnapshotError);
    expect((error as SnapshotError).reason).toBe('too-large');
  });

  it('a stopped child leaves no half-written object in the store', async () => {
    const gitDir = join(work, 'partial.git');
    const writer = child('writer', `
      const { mkdirSync, writeFileSync } = process.getBuiltinModule('node:fs');
      mkdirSync(request.gitDir + '/objects/ab', { recursive: true });
      writeFileSync(request.gitDir + '/objects/ab/' + 'c'.repeat(38) + '.tmp-' + process.pid, 'half');
      for (;;) {}`);
    mkdirSync(gitDir, { recursive: true });
    await expect(runSnapshot(request(gitDir), limits, undefined, writer)).rejects.toBeInstanceOf(SnapshotError);
    expect(readdirSync(join(gitDir, 'objects', 'ab'))).toEqual([]);
  });

  it("the child's refusal keeps its reason, and a GitHub failure keeps what the retry logic needs", async () => {
    const refuse = child('refuse', `process.stdout.write(JSON.stringify({ error: { kind: 'snapshot', message: 'blob does not hash', reason: 'integrity' } }));`);
    const refused = await runSnapshot(request(), limits, undefined, refuse).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(SnapshotError);
    expect(refused).toMatchObject({ reason: 'integrity', message: 'blob does not hash' });

    const limited = child('limited', `process.stdout.write(JSON.stringify({ error: { kind: 'github', method: 'GET', path: '/x', status: 403, body: 'rate limit', rateLimited: true, retryAt: 123 } }));`);
    const failure = await runSnapshot(request(), limits, undefined, limited).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GitHubError);
    expect(failure).toMatchObject({ status: 403, rateLimited: true, retryAt: 123 });
  });

  it('the token reaches the child on stdin only: not in its arguments or environment', async () => {
    const spy = child('spy', `process.stdout.write(JSON.stringify({ error: { kind: 'other', message: JSON.stringify({ argv: process.argv, env: process.env, token: request.token }) } }));`);
    const error = (await runSnapshot(request(), limits, undefined, spy).catch((e: unknown) => e)) as Error;
    const seen = JSON.parse(error.message) as { argv: string[]; env: Record<string, string>; token: string };
    expect(seen.token).toBe('ghs_test');
    expect(JSON.stringify(seen.argv)).not.toContain('ghs_test');
    expect(JSON.stringify(seen.env)).not.toContain('ghs_test');
    expect(Object.keys(seen.env).filter((key) => key.startsWith('DIFFWATCH'))).toEqual([]);
  });

  it('a crash of the child is an error, not a hang', async () => {
    const crash = child('crash', 'process.exit(9);');
    await expect(runSnapshot(request(), limits, undefined, crash)).rejects.toThrow(/exited/);
    expect(existsSync(join(work, 'store.git', 'objects'))).toBe(false);
  });
});
