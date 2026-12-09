// The GitHub REST calls the Action makes, with Node's built-in fetch (no SDK dependency).
// Takes: API URL, "owner/repo", PR number and token. Returns: a GitHubApi (see publish.ts).
// Requests go through github/rest.ts: bounded retries (decision #56), and GitHubErrors that carry
// GitHub's own message, which says what is wrong (e.g. a missing permission).
import { GitHubError, restClient, type RestOptions } from '../github/rest.js';
import type { CheckRunRequest, GitHubApi, IssueComment } from './publish.js';

/** At most 3,000 comments are read when looking for DiffWatch's own. */
export const MAX_COMMENT_PAGES = 30;

/** `token` may be a function: the App's installation tokens rotate (see github/rest.ts). */
export type GitHubTarget = { apiUrl: string; repository: string; pullNumber: number; token: string | (() => Promise<string>) };

export { GitHubError };

/** Test seams: waiting is faked in tests so retries run instantly. */
export type GitHubOptions = RestOptions;

export function gitHubApi(target: GitHubTarget, fetchImpl: typeof fetch = fetch, options: GitHubOptions = {}): GitHubApi {
  const client = restClient(target.apiUrl, target.token, fetchImpl, options);
  const base = `/repos/${target.repository}`;
  const call = (method: string, path: string, body?: unknown) => client.json(method, `${base}${path}`, body);

  return {
    async createCheckRun(request: CheckRunRequest) {
      await call('POST', '/check-runs', request);
    },
    async listComments() {
      // 100 per page, oldest first, until a short page: our comment is usually near the top. Bounded
      // (L10): past the cap, a missing own comment means a new one, never an unbounded crawl.
      const all: IssueComment[] = [];
      for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
        const batch = (await call('GET', `/issues/${target.pullNumber}/comments?per_page=100&page=${page}`)) as IssueComment[];
        all.push(...batch);
        if (batch.length < 100) break;
      }
      return all;
    },
    async createComment(body: string) {
      const created = (await call('POST', `/issues/${target.pullNumber}/comments`, { body })) as { id: number };
      return created.id;
    },
    async updateComment(id: number, body: string) {
      await call('PATCH', `/issues/comments/${id}`, { body });
    },
    async deleteComment(id: number) {
      await call('DELETE', `/issues/comments/${id}`);
    },
    async pullHeadSha() {
      const pull = (await call('GET', `/pulls/${target.pullNumber}`)) as { head: { sha: string } };
      return pull.head.sha;
    },
  };
}
