// Unit tests for the GitHub Action's publishing step (src/action/publish.ts): the Check Run,
// the one PR comment updated in place, and the read-only fork case. The GitHub API is faked;
// no network is used.
import { restClient } from '../src/github/rest.js';
import { describe, expect, it } from 'vitest';
import { checkRunRequest, commentBody, conclusionFor, findOwnComment, keepGate, MARKER, publish, truncate, type GitHubApi } from '../src/action/publish.js';
import { feedbackLine, feedbackUrl, type FeedbackSource } from '../src/action/feedback.js';
import { formatText } from '../src/report/text.js';
import { GitHubError, gitHubApi } from '../src/action/github.js';
import type { Report } from '../src/types.js';

function report(breaking: number, possiblyBreaking = 0, nonBreaking = 0): Report {
  return {
    schemaVersion: 1,
    base: { ref: 'abc1234', sha: 'abc1234000000000000000000000000000000000' },
    head: { ref: 'def5678', sha: 'def5678000000000000000000000000000000000' },
    findings: [],
    globalImpact: [],
    untraced: [],
    summary: { breaking, possiblyBreaking, nonBreaking, filesChanged: 1 },
  };
}

type Comment = { id: number; body: string; user: { type: string } };

/**
 * Records every call. `existing` is what every list returns, unless `laterLists` is given: then the
 * first list returns `existing` and each later one the next entry (another run's comment appearing).
 */
function fakeApi(existing: Comment[] = [], prHead = 'def5678', laterLists: Comment[][] = []) {
  const calls: string[] = [];
  let lists = 0;
  const api: GitHubApi = {
    async pullHeadSha() {
      calls.push('head');
      return prHead;
    },
    async createCheckRun(request) {
      calls.push(`check-run ${request.conclusion} ${request.output.title}`);
    },
    async listComments() {
      calls.push('list');
      lists++;
      return lists === 1 || laterLists.length === 0 ? existing : laterLists[Math.min(lists - 2, laterLists.length - 1)]!;
    },
    async createComment(body) {
      calls.push(`create ${body.startsWith(MARKER)}`);
      return 99;
    },
    async updateComment(id, body) {
      calls.push(`update ${id} ${body.startsWith(MARKER)}`);
    },
    async deleteComment(id) {
      calls.push(`delete ${id}`);
    },
  };
  return { api, calls };
}

describe('Check Run', () => {
  it('is success with no breaking change, neutral with one, failure only if asked', () => {
    expect(conclusionFor(report(0, 2, 1), false)).toBe('success');
    expect(conclusionFor(report(1), false)).toBe('neutral');
    expect(conclusionFor(report(1), true)).toBe('failure');
    expect(conclusionFor(report(0, 3), true)).toBe('success');
  });

  it('names the counts in the title and puts the report in the summary, for the head commit', () => {
    const request = checkRunRequest(report(2, 0, 1), '# DiffWatch\nbody', 'def5678', false);
    expect(request).toEqual({
      name: 'DiffWatch',
      head_sha: 'def5678',
      status: 'completed',
      conclusion: 'neutral',
      output: { title: '2 breaking · 0 possibly breaking · 1 non-breaking', summary: '# DiffWatch\nbody' },
    });
  });
});

describe('Check Run title and internal breaks with every caller updated (decision #52)', () => {
  it('names them apart, and they alone keep the run green', () => {
    const r = report(0, 0, 1);
    r.summary.breakingCallersUpdated = 2;
    expect(checkRunRequest(r, '#', 'abc', true).output.title).toBe('0 breaking · 0 possibly breaking · 1 non-breaking · 2 breaking (internal) with all callers updated');
    expect(conclusionFor(r, true)).toBe('success');
  });
});

describe('PR comment', () => {
  it('starts with the hidden marker and says which commit it is for', () => {
    const body = commentBody('# DiffWatch\nbody', 'def5678000000');
    expect(body.startsWith(`${MARKER}\n`)).toBe(true);
    expect(body).toContain('# DiffWatch\nbody');
    expect(body).toContain('`def5678`');
  });

  it('finds its own earlier comment: a bot comment with the marker, not a person quoting it', () => {
    const comments = [
      { id: 1, body: `quoting ${MARKER}`, user: { type: 'User' } },
      { id: 2, body: 'unrelated bot', user: { type: 'Bot' } },
      { id: 3, body: `${MARKER}\nold report`, user: { type: 'Bot' } },
      { id: 4, body: `${MARKER}\nolder duplicate`, user: { type: 'Bot' } },
    ];
    expect(findOwnComment(comments)).toBe(3);
    expect(findOwnComment(comments.slice(0, 2))).toBeUndefined();
  });

  it('cuts a report that is too long for GitHub at a line break, and says so', () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n');
    const cut = truncate(text, 200);
    expect(cut.length).toBeLessThanOrEqual(200);
    expect(cut.endsWith('the full report is in the job summary._')).toBe(true);
    expect(cut).toMatch(/line \d+\n\n_/);
    expect(truncate('short', 200)).toBe('short');
  });
});

describe('publish', () => {
  const context = { headSha: 'def5678', failOnBreaking: false, readOnly: false };

  it('first push: creates the Check Run and a new comment', async () => {
    const { api, calls } = fakeApi();
    expect(await publish(report(1), '# r', context, api)).toEqual({ checkRun: true, comment: 'created', warnings: [] });
    expect(calls).toEqual(['check-run neutral 1 breaking · 0 possibly breaking · 0 non-breaking', 'list', 'head', 'create true', 'list']);
  });

  it('later pushes: updates the same comment in place instead of adding one', async () => {
    const { api, calls } = fakeApi([{ id: 42, body: `${MARKER}\nold`, user: { type: 'Bot' } }]);
    expect(await publish(report(0), '# r', context, api)).toEqual({ checkRun: true, comment: 'updated', warnings: [] });
    expect(calls).toEqual(['check-run success 0 breaking · 0 possibly breaking · 0 non-breaking', 'list', 'head', 'update 42 true']);
  });

  it('fork PR (read-only token): posts nothing', async () => {
    const { api, calls } = fakeApi();
    expect(await publish(report(1), '# r', { ...context, readOnly: true }, api)).toEqual({ checkRun: false, comment: 'skipped', warnings: [] });
    expect(calls).toEqual([]);
  });

  it('a newer commit was pushed meanwhile: posts the Check Run for its own commit, leaves the comment alone', async () => {
    const { api, calls } = fakeApi([{ id: 42, body: `${MARKER}\nnewer`, user: { type: 'Bot' } }], 'fff9999');
    const result = await publish(report(1), '# r', context, api);
    expect(result.comment).toBe('stale');
    expect(calls).toEqual(['check-run neutral 1 breaking · 0 possibly breaking · 0 non-breaking', 'list', 'head']);
  });

  // M3 / TOCTOU: the head is read after the slow list, right before the write, so the window in
  // which a newer push can slip between check and write is a single request.
  it('reads the PR head after listing comments, immediately before writing', async () => {
    const { api, calls } = fakeApi([{ id: 42, body: `${MARKER}\nold`, user: { type: 'Bot' } }]);
    await publish(report(0), '# r', context, api);
    expect(calls.slice(1)).toEqual(['list', 'head', 'update 42 true']);
  });

  it('two runs created a comment at the same time: keeps the oldest, deletes its own new one', async () => {
    const own = (id: number) => ({ id, body: `${MARKER}\nsame commit`, user: { type: 'Bot' } });
    const { api, calls } = fakeApi([], 'def5678', [[own(7), own(99)]]);
    expect(await publish(report(1), '# r', context, api)).toMatchObject({ comment: 'updated' });
    expect(calls.slice(1)).toEqual(['list', 'head', 'create true', 'list', 'delete 99', 'update 7 true']);
  });

  it('two runs created a comment at the same time, and ours is the oldest: keeps ours, deletes nothing', async () => {
    const own = (id: number) => ({ id, body: `${MARKER}\nsame commit`, user: { type: 'Bot' } });
    const { api, calls } = fakeApi([], 'def5678', [[own(99), own(120)]]);
    expect(await publish(report(1), '# r', context, api)).toMatchObject({ comment: 'created' });
    expect(calls.slice(1)).toEqual(['list', 'head', 'create true', 'list']);
  });

  it('never deletes a comment that is not its own, even one with the marker written by a person', async () => {
    const person = { id: 5, body: `${MARKER}\nquoted by a person`, user: { type: 'User' } };
    const { api, calls } = fakeApi([], 'def5678', [[person, { id: 99, body: `${MARKER}\nours`, user: { type: 'Bot' } }]]);
    expect(await publish(report(1), '# r', context, api)).toMatchObject({ comment: 'created' });
    expect(calls).not.toContain('delete 99');
    expect(calls).not.toContain('delete 5');
  });

  it('no permission for the Check Run (e.g. a Dependabot PR): warns and still posts the comment', async () => {
    const { api, calls } = fakeApi();
    api.createCheckRun = async () => {
      throw new GitHubError('POST', '/check-runs', 403, 'Resource not accessible by integration');
    };
    const result = await publish(report(1), '# r', context, api);
    expect(result).toMatchObject({ checkRun: false, comment: 'created' });
    expect(result.warnings.join()).toMatch(/Check Run.*403.*checks: write/);
    expect(calls).toEqual(['list', 'head', 'create true', 'list']);
  });

  it('no permission for the comment: warns, keeps the Check Run', async () => {
    const { api } = fakeApi();
    api.createComment = async () => {
      throw new GitHubError('POST', '/issues/7/comments', 403, 'Resource not accessible by integration');
    };
    const result = await publish(report(1), '# r', context, api);
    expect(result).toMatchObject({ checkRun: true, comment: 'no-permission' });
    expect(result.warnings.join()).toMatch(/comment.*403.*pull-requests: write/);
  });

  it('any other failure is not hidden: a server error after retries fails the run', async () => {
    const { api } = fakeApi();
    api.createCheckRun = async () => {
      throw new GitHubError('POST', '/check-runs', 502, 'Bad Gateway');
    };
    await expect(publish(report(1), '# r', context, api)).rejects.toThrow(/502/);
  });

  it('a rate limit is not mistaken for a missing permission', async () => {
    const { api } = fakeApi();
    api.createCheckRun = async () => {
      throw new GitHubError('POST', '/check-runs', 403, 'API rate limit exceeded', true);
    };
    await expect(publish(report(1), '# r', context, api)).rejects.toThrow(/rate limit/);
  });
});

describe('keepGate: fail-on-breaking still fails when no Check Run could carry it (A6)', () => {
  it('fails the job only when asked, breaking, and the Check Run was not posted', () => {
    expect(keepGate(report(1), true, { checkRun: false, comment: 'created', warnings: [] })).toBe(true);
    expect(keepGate(report(1), true, { checkRun: true, comment: 'created', warnings: [] })).toBe(false);
    expect(keepGate(report(1), false, { checkRun: false, comment: 'skipped', warnings: [] })).toBe(false);
    expect(keepGate(report(0), true, { checkRun: false, comment: 'skipped', warnings: [] })).toBe(false);
  });
});

describe('gitHubApi (fetch faked)', () => {
  const target = { apiUrl: 'https://api.github.test', repository: 'o/r', pullNumber: 7, token: 't0k' };

  it('reads every page of comments, sends the token, and patches by comment id', async () => {
    const seen: string[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen.push(`${init.method} ${url.replace(target.apiUrl, '')} ${(init.headers as Record<string, string>).authorization}`);
      const page = Number(new URL(url).searchParams.get('page') ?? 0);
      const body = page === 1 ? Array.from({ length: 100 }, (_, i) => ({ id: i })) : page === 2 ? [{ id: 100 }] : {};
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const api = gitHubApi(target, fakeFetch);
    expect((await api.listComments()).length).toBe(101);
    await api.updateComment(5, 'x');
    expect(seen).toEqual([
      'GET /repos/o/r/issues/7/comments?per_page=100&page=1 Bearer t0k',
      'GET /repos/o/r/issues/7/comments?per_page=100&page=2 Bearer t0k',
      'PATCH /repos/o/r/issues/comments/5 Bearer t0k',
    ]);
  });

  it('creates a comment and returns its id; deletes by comment id', async () => {
    const seen: string[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen.push(`${init.method} ${url.replace(target.apiUrl, '')}`);
      return init.method === 'POST' ? new Response(JSON.stringify({ id: 321 }), { status: 201 }) : new Response(null, { status: 204 });
    }) as typeof fetch;
    const api = gitHubApi(target, fakeFetch);
    expect(await api.createComment('x')).toBe(321);
    await api.deleteComment(321);
    expect(seen).toEqual(['POST /repos/o/r/issues/7/comments', 'DELETE /repos/o/r/issues/comments/321']);
  });

  it("fails with GitHub's own message, e.g. a missing permission", async () => {
    const fakeFetch = (async () => new Response('{"message":"Resource not accessible by integration"}', { status: 403 })) as unknown as typeof fetch;
    await expect(gitHubApi(target, fakeFetch).createComment('x')).rejects.toThrow(/403.*Resource not accessible by integration/);
  });

  /** Serves the given responses in order (a thrown Error = network failure) and records waits. */
  function scripted(responses: (Response | Error)[]) {
    let calls = 0;
    const waits: number[] = [];
    const signals: (AbortSignal | null | undefined)[] = [];
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      signals.push(init.signal);
      const next = responses[calls++]!;
      if (next instanceof Error) throw next;
      return next;
    }) as unknown as typeof fetch;
    const api = gitHubApi(target, fakeFetch, { sleep: async (ms) => void waits.push(ms) });
    return { api, waits, signals, calls: () => calls };
  }

  it('retries a server error with backoff, then succeeds', async () => {
    const s = scripted([new Response('', { status: 502 }), new Response('', { status: 503 }), new Response(null, { status: 204 })]);
    await s.api.updateComment(1, 'x');
    expect(s.calls()).toBe(3);
    expect(s.waits).toEqual([1000, 2000]);
  });

  it('gives up after 3 attempts with the last error', async () => {
    const s = scripted([new Response('', { status: 500 }), new Response('', { status: 500 }), new Response('boom', { status: 500 })]);
    await expect(s.api.updateComment(1, 'x')).rejects.toThrow(/500.*boom/);
    expect(s.calls()).toBe(3);
  });

  it('retries a network failure', async () => {
    const s = scripted([new TypeError('fetch failed'), new Response(null, { status: 204 })]);
    await s.api.updateComment(1, 'x');
    expect(s.calls()).toBe(2);
  });

  it("waits as long as GitHub's retry-after says on 429 and on a secondary rate limit, capped at 60 s", async () => {
    const s = scripted([
      new Response('', { status: 429, headers: { 'retry-after': '7' } }),
      new Response('{"message":"You have exceeded a secondary rate limit"}', { status: 403, headers: { 'retry-after': '600' } }),
      new Response(null, { status: 204 }),
    ]);
    await s.api.updateComment(1, 'x');
    expect(s.waits).toEqual([7000, 60000]);
  });

  it('a rate limit that never clears is reported as one, not as a missing permission', async () => {
    const limited = () => new Response('{"message":"API rate limit exceeded"}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
    const s = scripted([limited(), limited(), limited()]);
    const error = await s.api.updateComment(1, 'x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).rateLimited).toBe(true);
  });

  it('does not retry a missing permission', async () => {
    const s = scripted([new Response('{"message":"Resource not accessible by integration"}', { status: 403 })]);
    await expect(s.api.updateComment(1, 'x')).rejects.toThrow(/403/);
    expect(s.calls()).toBe(1);
  });

  it('gives every request a timeout, so a hung connection cannot hold the job', async () => {
    const s = scripted([new Response(null, { status: 204 })]);
    await s.api.updateComment(1, 'x');
    expect(s.signals[0]).toBeInstanceOf(AbortSignal);
  });

  it('a call marked not idempotent is not retried after a timeout, network failure or server error, only after a rate limit (M1)', async () => {
    const calls: number[] = [];
    const run = async (responses: (Response | Error)[]) => {
      let i = 0;
      const fakeFetch = (async () => {
        const next = responses[i++]!;
        if (next instanceof Error) throw next;
        return next;
      }) as unknown as typeof fetch;
      const client = restClient('https://api.test', 't', fakeFetch, { sleep: async () => {} });
      const result = await client.json('POST', '/x', {}, { idempotent: false }).then(() => 'ok', () => 'failed');
      calls.push(i);
      return result;
    };
    expect(await run([new Response('', { status: 502 }), new Response('{}', { status: 201 })])).toBe('failed');
    expect(await run([new TypeError('fetch failed'), new Response('{}', { status: 201 })])).toBe('failed');
    expect(await run([new Response('', { status: 429, headers: { 'retry-after': '1' } }), new Response('{}', { status: 201 })])).toBe('ok');
    expect(calls).toEqual([1, 1, 2]);
  });

  it("reads the PR's current head commit", async () => {
    const s = scripted([new Response(JSON.stringify({ head: { sha: 'abc' } }), { status: 200 })]);
    expect(await s.api.pullHeadSha()).toBe('abc');
  });
});

describe('"Not useful?" links (decisions #53, #55)', () => {
  const finding = {
    id: 'src/lib/format.ts#formatPrice',
    export: { file: 'src/lib/format.ts', name: 'formatPrice', kind: 'function', status: 'modified' },
    severity: 'breaking',
    changes: [{ rule: 'param-removed', severity: 'breaking', detail: '' }, { rule: 'return-type-changed', severity: 'non-breaking', detail: '' }],
    visibility: 'internal',
    consumers: [],
    tests: [],
  } as unknown as Report['findings'][number];
  const publicPr = { repository: 'o/r', pullNumber: 7 };
  const linked = (r: Report, source?: FeedbackSource) => formatText(r, { afterHeading: (f) => feedbackLine(f, source) });

  it('puts one link right under each finding heading, and nowhere else', () => {
    const lines = linked({ ...report(1), findings: [finding] }).split('\n');
    const at = lines.indexOf('## BREAKING: `src/lib/format.ts#formatPrice` (function, modified)');
    expect(lines[at + 1]).toMatch(/^<sub>\[Not useful\?\]\(https:\/\/github\.com\/tusharrr5\/diffwatch\/issues\/new\?title=.+&body=.+\)<\/sub>$/);
    expect(lines.filter((line) => line.includes('Not useful?'))).toHaveLength(1);
  });

  it('still finds the heading when the id needs a longer code fence (a backtick in a path)', () => {
    const odd = { ...finding, id: 'src/a`b.ts#x' } as Report['findings'][number];
    const lines = linked({ ...report(1), findings: [odd] }).split('\n');
    const at = lines.findIndex((line) => line.startsWith('## BREAKING: '));
    expect(lines[at]).toBe('## BREAKING: ``src/a`b.ts#x`` (function, modified)');
    expect(lines[at + 1]).toContain('[Not useful?]');
  });

  it('public repo: prefills the finding id, severity, rules and the PR', () => {
    const url = new URL(feedbackUrl(finding, publicPr));
    expect(url.searchParams.get('title')).toBe('Not useful: src/lib/format.ts#formatPrice');
    const body = url.searchParams.get('body')!;
    expect(body).toContain('`src/lib/format.ts#formatPrice`');
    expect(body).toContain('breaking (param-removed, return-type-changed)');
    expect(body).toContain('https://github.com/o/r/pull/7');
  });

  it('private or unknown repo: no path, symbol, repo or PR in the link, only a stable reference', () => {
    const url = feedbackUrl(finding);
    expect(url).not.toMatch(/format|Price|lib|\bo%2Fr\b|pull/);
    const title = new URL(url).searchParams.get('title')!;
    expect(title).toMatch(/^Not useful: function finding [0-9a-f]{12}$/);
    expect(feedbackUrl(finding)).toBe(url); // same finding, same reference: repeats group together
    const body = new URL(url).searchParams.get('body')!;
    expect(body).toContain('breaking (param-removed, return-type-changed)');
    expect(body).toContain('names left out');
  });

  it('caps a very long id, so the link stays well under URL limits', () => {
    const long = { ...finding, id: `${'a/'.repeat(2000)}x.ts#x` } as Report['findings'][number];
    expect(feedbackUrl(long, publicPr).length).toBeLessThan(2000);
    expect(new URL(feedbackUrl(long, publicPr)).searchParams.get('title')!.endsWith('…')).toBe(true);
  });

  it('encodes parentheses, so an unbalanced one in a path (`app/(auth/x.ts`) cannot end the Markdown link early', () => {
    const odd = { ...finding, id: 'app/(auth/x.ts#x' } as Report['findings'][number];
    const url = feedbackUrl(odd, publicPr);
    expect(url).not.toMatch(/[()]/);
    expect(new URL(url).searchParams.get('title')).toBe('Not useful: app/(auth/x.ts#x');
  });

  it('the comment published for a PR carries the links; the Check Run does not', async () => {
    let posted = '';
    let summary = '';
    const api: GitHubApi = {
      async createCheckRun(request) {
        summary = request.output.summary;
      },
      async listComments() {
        return [];
      },
      async createComment(body) {
        posted = body;
        return 1;
      },
      async updateComment() {},
      async deleteComment() {},
      async pullHeadSha() {
        return 'abc';
      },
    };
    const r = { ...report(1), findings: [finding] };
    await publish(r, formatText(r), { headSha: 'abc', failOnBreaking: false, readOnly: false }, api);
    expect(posted).toContain('[Not useful?](https://github.com/tusharrr5/diffwatch/issues/new?');
    expect(summary).not.toContain('Not useful?');
  });
});
