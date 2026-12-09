// A fake GitHub REST API on a local HTTP port, backed by a real git repo, for the App's tests.
// It answers the calls the App makes (installation tokens, compare, commits, trees, tarball, blobs,
// check runs, PR comments, pulls) the way GitHub does, and records every request it got.
import { execFileSync } from 'node:child_process';
import { createVerify } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Recorded = { method: string; path: string; auth: string; body: unknown };

export type FakeGitHub = {
  url: string;
  requests: Recorded[];
  checkRuns: Map<number, { head_sha: string; status: string; external_id?: string; conclusion?: string; output?: { title: string; summary: string } }>;
  comments: Map<number, { body: string }>;
  /** What GET /pulls/:n reports as the PR's head now (a later push changes it). */
  pullHeads: Map<number, string>;
  /** Make a path fail: return a status for it while `fail` says so. */
  fail: (method: string, path: string) => number | undefined;
  tamper: (path: string, body: Buffer) => Buffer;
  /** Hold the answer to a path for this many milliseconds (a slow GitHub). */
  delay: (path: string) => number;
  close(): Promise<void>;
};

export const INSTALLATION_TOKEN = `ghs_${'T'.repeat(36)}`;

export async function startFakeGitHub(repo: string, publicKey: string, appId: string): Promise<FakeGitHub> {
  const git = (args: string[]) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 2 ** 28 });
  const state: Omit<FakeGitHub, 'url' | 'close'> = {
    requests: [],
    checkRuns: new Map(),
    comments: new Map(),
    pullHeads: new Map(),
    fail: () => undefined,
    tamper: (_path, body) => body,
    delay: () => 0,
  };
  let nextId = 1;

  const validJwt = (auth: string) => {
    const token = auth.replace(/^Bearer /, '');
    const [header, payload, signature] = token.split('.');
    if (!header || !payload || !signature) return false;
    const ok = createVerify('RSA-SHA256').update(`${header}.${payload}`).verify(publicKey, Buffer.from(signature, 'base64url'));
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { iss: string; exp: number };
    return ok && claims.iss === appId && claims.exp * 1000 > Date.now();
  };

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const path = req.url ?? '/';
      const method = req.method ?? 'GET';
      const auth = String(req.headers.authorization ?? '');
      const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString()) as unknown) : undefined;
      state.requests.push({ method, path, auth, body });
      const send = (status: number, data: unknown) => {
        const buffer = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
        const answer = () => res.writeHead(status, { 'content-type': Buffer.isBuffer(data) ? 'application/octet-stream' : 'application/json' }).end(state.tamper(path, buffer));
        const wait = state.delay(path);
        if (wait > 0) setTimeout(answer, wait);
        else answer();
      };
      const failure = state.fail(method, path);
      if (failure !== undefined) return send(failure, { message: 'injected failure' });

      let m: RegExpMatchArray | null;
      if ((m = path.match(/^\/app\/installations\/(\d+)\/access_tokens$/)) && method === 'POST') {
        if (!validJwt(auth)) return send(401, { message: 'bad JWT' });
        return send(201, { token: INSTALLATION_TOKEN, expires_at: new Date(Date.now() + 3600_000).toISOString() });
      }
      if (auth !== `Bearer ${INSTALLATION_TOKEN}`) return send(401, { message: 'bad token' });
      if ((m = path.match(/^\/repos\/o\/r\/compare\/(\w+)\.\.\.(\w+)$/))) return send(200, { merge_base_commit: { sha: git(['merge-base', m[1]!, m[2]!]).toString().trim() } });
      if ((m = path.match(/^\/repos\/o\/r\/git\/commits\/(\w+)$/))) return send(200, { tree: { sha: git(['rev-parse', `${m[1]}^{tree}`]).toString().trim() } });
      if ((m = path.match(/^\/repos\/o\/r\/git\/trees\/(\w+)\?recursive=1$/))) {
        const tree = git(['ls-tree', '-r', '-t', '-l', '-z', m[1]!]).toString('utf8').split('\0').filter(Boolean).map((line) => {
          const [meta, entryPath] = line.split('\t') as [string, string];
          const [mode, type, sha, size] = meta.trim().split(/\s+/) as [string, string, string, string];
          return { path: entryPath, mode, type, sha, ...(type === 'blob' ? { size: Number(size) } : {}) };
        });
        return send(200, { tree, truncated: false });
      }
      if ((m = path.match(/^\/repos\/o\/r\/tarball\/(\w+)$/))) return send(200, git(['archive', '--format=tar.gz', `--prefix=o-r-${m[1]!.slice(0, 7)}/`, m[1]!]));
      if ((m = path.match(/^\/repos\/o\/r\/git\/blobs\/(\w+)$/))) return send(200, git(['cat-file', 'blob', m[1]!]));
      if ((m = path.match(/^\/repos\/o\/r\/commits\/(\w+)\/check-runs\?/)) && method === 'GET') {
        const runs = [...state.checkRuns].filter(([, run]) => run.head_sha === m![1]).map(([id, run]) => ({ id, ...run, name: 'DiffWatch' }));
        return send(200, { total_count: runs.length, check_runs: runs });
      }
      if (path === '/repos/o/r/check-runs' && method === 'POST') {
        const id = nextId++;
        state.checkRuns.set(id, { ...(body as { head_sha: string; status: string }) });
        return send(201, { id });
      }
      if ((m = path.match(/^\/repos\/o\/r\/check-runs\/(\d+)$/)) && method === 'PATCH') {
        const run = state.checkRuns.get(Number(m[1]));
        if (run === undefined) return send(404, { message: 'no such check run' });
        Object.assign(run, body);
        return send(200, { id: Number(m[1]) });
      }
      if ((m = path.match(/^\/repos\/o\/r\/issues\/(\d+)\/comments/))) {
        if (method === 'GET') return send(200, [...state.comments].map(([id, c]) => ({ id, body: c.body, user: { type: 'Bot' } })));
        const id = nextId++;
        state.comments.set(id, { body: (body as { body: string }).body });
        return send(201, { id });
      }
      if ((m = path.match(/^\/repos\/o\/r\/issues\/comments\/(\d+)$/)) && method === 'PATCH') {
        state.comments.set(Number(m[1]), { body: (body as { body: string }).body });
        return send(200, {});
      }
      if ((m = path.match(/^\/repos\/o\/r\/pulls\/(\d+)$/))) return send(200, { head: { sha: state.pullHeads.get(Number(m[1])) } });
      send(404, { message: `not faked: ${method} ${path}` });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const fake = state as FakeGitHub;
  fake.url = `http://127.0.0.1:${port}`;
  fake.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return fake;
}
