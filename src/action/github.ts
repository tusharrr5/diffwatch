// The GitHub REST calls the Action makes, with Node's built-in fetch (no SDK dependency).
// Takes: API URL, "owner/repo", PR number and token. Returns: a GitHubApi (see publish.ts).
// Errors carry GitHub's own message, which says what is wrong (e.g. a missing permission).
import type { CheckRunRequest, GitHubApi, IssueComment } from './publish.js';

export type GitHubTarget = { apiUrl: string; repository: string; pullNumber: number; token: string };

export function gitHubApi(target: GitHubTarget, fetchImpl: typeof fetch = fetch): GitHubApi {
  const base = `${target.apiUrl}/repos/${target.repository}`;

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${target.token}`,
        'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`GitHub ${method} ${path} failed (${response.status}): ${text.slice(0, 500)}`);
    }
    return response.status === 204 ? undefined : response.json();
  }

  return {
    async createCheckRun(request: CheckRunRequest) {
      await call('POST', '/check-runs', request);
    },
    async listComments() {
      // 100 per page, oldest first, until a short page: our comment is usually near the top.
      const all: IssueComment[] = [];
      for (let page = 1; ; page++) {
        const batch = (await call('GET', `/issues/${target.pullNumber}/comments?per_page=100&page=${page}`)) as IssueComment[];
        all.push(...batch);
        if (batch.length < 100) return all;
      }
    },
    async createComment(body: string) {
      await call('POST', `/issues/${target.pullNumber}/comments`, { body });
    },
    async updateComment(id: number, body: string) {
      await call('PATCH', `/issues/comments/${id}`, { body });
    },
  };
}
