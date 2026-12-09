// Regression tests for the low-severity findings of the final security review (L1, L8, L10, S3,
// and the informational pax-size and logger findings). Each failed before its fix.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { workflowCommand } from '../src/action/commands.js';
import { gitHubApi, MAX_COMMENT_PAGES } from '../src/action/github.js';
import { createLogger, MAX_TEMPORARY_SECRETS } from '../src/app/log.js';
import { restClient } from '../src/github/rest.js';
import { readTar } from '../src/github/tar.js';
import { classifyUsage } from '../src/graph/namespaceUsage.js';
import { code } from '../src/report/markdown.js';

describe('L1: names in usage details are code spans that a backtick cannot break', () => {
  it('a member read as ns["a`b"] stays inside its code span', () => {
    const result = classifyUsage([{ path: ['a`b'], end: 'use', line: 3 }], ['a`b', 'x'], 'ns');
    expect(result?.detail).toContain(code('ns.a`b'));
    expect(result?.detail).not.toContain('`ns.a`b`,');
  });
});

describe('L8: workflow commands carry PR-controlled text as data only', () => {
  it('a line break cannot start a second command, and % is escaped first', () => {
    const line = workflowCommand('warning', 'bad file\n::add-mask::x\r100%');
    expect(line).toBe('::warning::bad file%0A::add-mask::x%0D100%25');
    expect(line.split('\n')).toHaveLength(1);
  });
});

describe('L10: comment listing is bounded', () => {
  it(`stops after ${MAX_COMMENT_PAGES} pages even if GitHub keeps answering full pages`, async () => {
    let calls = 0;
    const fakeFetch = (async () => {
      calls++;
      return new Response(JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ id: calls * 1000 + i, body: 'x' }))), { status: 200 });
    }) as unknown as typeof fetch;
    const api = gitHubApi({ apiUrl: 'https://api.test', repository: 'o/r', pullNumber: 1, token: 't' }, fakeFetch);
    const comments = await api.listComments();
    expect(calls).toBe(MAX_COMMENT_PAGES);
    expect(comments).toHaveLength(MAX_COMMENT_PAGES * 100);
  });
});

describe('tar: a negative or non-numeric pax size is refused, not looped on', () => {
  function paxArchive(size: string): Buffer {
    const record = (text: string) => `${text.length + String(text.length + 3).length + 1} ${text}\n`;
    const body = Buffer.from(record(`size=${size}`).replace(/^\d+/, (n) => String(Number(n))));
    const header = Buffer.alloc(512);
    header.write('pax', 0);
    header.write(body.length.toString(8).padStart(11, '0'), 124);
    header.write('x', 156);
    const data = Buffer.alloc(512);
    body.copy(data);
    const file = Buffer.alloc(512);
    file.write('a/b.ts', 0);
    file.write('0'.padStart(11, '0'), 124);
    file.write('0', 156);
    return Buffer.concat([header, data, file, Buffer.alloc(1024)]);
  }
  it.each(['-512', 'abc'])('size=%s', (size) => {
    expect(() => readTar(paxArchive(size), () => true)).toThrow(/size/);
  });
});

describe('logger: issued tokens are remembered for redaction, but not forever', () => {
  it(`keeps lasting secrets and at most ${MAX_TEMPORARY_SECRETS} temporary ones`, () => {
    const lines: string[] = [];
    const log = createLogger((line) => lines.push(line));
    log.secret('the-webhook-secret');
    for (let i = 0; i <= MAX_TEMPORARY_SECRETS; i++) log.secret(`temporary-token-${i}`, { temporary: true });
    log.info('x', { a: 'the-webhook-secret', b: `temporary-token-${MAX_TEMPORARY_SECRETS}`, c: 'temporary-token-0' });
    expect(lines[0]).not.toContain('the-webhook-secret');
    expect(lines[0]).not.toContain(`temporary-token-${MAX_TEMPORARY_SECRETS}`);
    expect(lines[0]).toContain('temporary-token-0'); // the oldest was let go
  });
});

describe('S3: a redirect to another host does not carry the token', () => {
  it('the token is sent to the API, and not to where a tarball redirect points', async () => {
    const seen: (string | undefined)[] = [];
    const target = createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.end('archive');
    });
    await new Promise<void>((done) => target.listen(0, '127.0.0.1', done));
    const targetUrl = `http://localhost:${(target.address() as AddressInfo).port}/archive`;
    const api = createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(302, { location: targetUrl }).end();
    });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
    try {
      const client = restClient(`http://127.0.0.1:${(api.address() as AddressInfo).port}`, 'ghs_secret_token', fetch, { sleep: async () => {} });
      const bytes = await client.bytes('/repos/o/r/tarball/abc', 'application/vnd.github+json', 1024);
      expect(bytes.toString()).toBe('archive');
      expect(seen[0]).toMatch(/ghs_secret_token/);
      expect(seen[1]).toBeUndefined();
    } finally {
      api.close();
      target.close();
    }
  });
});
