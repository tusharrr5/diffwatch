// Unit tests for the GitHub Action's publishing step (src/action/publish.ts): the Check Run,
// the one PR comment updated in place, and the read-only fork case. The GitHub API is faked;
// no network is used.
import { describe, expect, it } from 'vitest';
import { checkRunRequest, commentBody, conclusionFor, findOwnComment, MARKER, publish, truncate, type GitHubApi } from '../src/action/publish.js';
import { feedbackUrl, withFeedbackLinks } from '../src/action/feedback.js';
import { gitHubApi } from '../src/action/github.js';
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

/** Records every call, and serves a fixed list of existing comments. */
function fakeApi(existing: { id: number; body: string; user: { type: string } }[] = []) {
  const calls: string[] = [];
  const api: GitHubApi = {
    async createCheckRun(request) {
      calls.push(`check-run ${request.conclusion} ${request.output.title}`);
    },
    async listComments() {
      calls.push('list');
      return existing;
    },
    async createComment(body) {
      calls.push(`create ${body.startsWith(MARKER)}`);
    },
    async updateComment(id, body) {
      calls.push(`update ${id} ${body.startsWith(MARKER)}`);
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
    expect(await publish(report(1), '# r', context, api)).toEqual({ checkRun: true, comment: 'created' });
    expect(calls).toEqual(['check-run neutral 1 breaking · 0 possibly breaking · 0 non-breaking', 'list', 'create true']);
  });

  it('later pushes: updates the same comment in place instead of adding one', async () => {
    const { api, calls } = fakeApi([{ id: 42, body: `${MARKER}\nold`, user: { type: 'Bot' } }]);
    expect(await publish(report(0), '# r', context, api)).toEqual({ checkRun: true, comment: 'updated' });
    expect(calls).toEqual(['check-run success 0 breaking · 0 possibly breaking · 0 non-breaking', 'list', 'update 42 true']);
  });

  it('fork PR (read-only token): posts nothing', async () => {
    const { api, calls } = fakeApi();
    expect(await publish(report(1), '# r', { ...context, readOnly: true }, api)).toEqual({ checkRun: false, comment: 'skipped' });
    expect(calls).toEqual([]);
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

  it("fails with GitHub's own message, e.g. a missing permission", async () => {
    const fakeFetch = (async () => new Response('{"message":"Resource not accessible by integration"}', { status: 403 })) as unknown as typeof fetch;
    await expect(gitHubApi(target, fakeFetch).createComment('x')).rejects.toThrow(/403.*Resource not accessible by integration/);
  });
});

describe('"Not useful?" links (decision #53)', () => {
  const finding = {
    id: 'src/lib/format.ts#formatPrice',
    export: { file: 'src/lib/format.ts', name: 'formatPrice', kind: 'function', status: 'modified' },
    severity: 'breaking',
    changes: [{ rule: 'param-removed', severity: 'breaking', detail: '' }, { rule: 'return-type-changed', severity: 'non-breaking', detail: '' }],
    visibility: 'internal',
    consumers: [],
    tests: [],
  } as unknown as Report['findings'][number];
  const text = '# DiffWatch\n\n## BREAKING: `src/lib/format.ts#formatPrice` (function, modified)\n\n- before: `x`\n\n## Global impact\n';

  it('puts one link under each finding heading, and nowhere else', () => {
    const lines = withFeedbackLinks(text, [finding]).split('\n');
    const at = lines.indexOf('## BREAKING: `src/lib/format.ts#formatPrice` (function, modified)');
    expect(lines[at + 1]).toMatch(/^<sub>\[Not useful\?\]\(https:\/\/github\.com\/tusharrr5\/diffwatch\/issues\/new\?title=.+&body=.+\)<\/sub>$/);
    expect(lines.filter((line) => line.includes('Not useful?'))).toHaveLength(1);
  });

  it('prefills the finding id, severity and rules; the PR only for a public repo', () => {
    const url = new URL(feedbackUrl(finding));
    expect(url.searchParams.get('title')).toBe('Not useful: src/lib/format.ts#formatPrice');
    const body = url.searchParams.get('body')!;
    expect(body).toContain('`src/lib/format.ts#formatPrice`');
    expect(body).toContain('breaking (param-removed, return-type-changed)');
    expect(body).not.toContain('/pull/');
    const withPr = new URL(feedbackUrl(finding, { repository: 'o/r', pullNumber: 7 })).searchParams.get('body')!;
    expect(withPr).toContain('https://github.com/o/r/pull/7');
  });

  it('encodes parentheses, so an unbalanced one in a path (`app/(auth/x.ts`) cannot end the Markdown link early', () => {
    const odd = { ...finding, id: 'app/(auth/x.ts#x' } as Report['findings'][number];
    const url = feedbackUrl(odd);
    expect(url).not.toMatch(/[()]/);
    expect(new URL(url).searchParams.get('title')).toBe('Not useful: app/(auth/x.ts#x');
  });

  it('the comment published for a PR carries the links', async () => {
    let posted = '';
    const api: GitHubApi = {
      async createCheckRun() {},
      async listComments() {
        return [];
      },
      async createComment(body) {
        posted = body;
      },
      async updateComment() {},
    };
    const r = { ...report(1), findings: [finding] };
    await publish(r, text, { headSha: 'abc', failOnBreaking: false, readOnly: false }, api);
    expect(posted).toContain('[Not useful?](https://github.com/tusharrr5/diffwatch/issues/new?');
  });
});
