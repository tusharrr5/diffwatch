# Manual tests

These are checks that need something automation can't provide: a second GitHub account, a click in a browser, or GitHub's own permission model. Each test lists its setup, its steps, and what counts as a pass. Record each run in [PROGRESS.md](PROGRESS.md) with the date, the commit tested and the run's link. **None of these have been run yet.**

The unit tests in `test/action.test.ts` cover the same logic with GitHub faked. These manual tests check that GitHub really behaves the way those fakes assume.

## M1. Pull request from a fork (read-only token)

**Needs:** a second GitHub account (call it B). The repo under test is a public repo owned by account A that uses the Action, e.g. a public copy of `diffwatch-sandbox`.

1. As A, make sure the repo's workflow uses the commit under test (`uses: tusharrr5/diffwatch@<sha>`). Under *Settings → Actions → General → Fork pull request workflows*, leave the default: approval required for first-time contributors.
2. As B, fork the repo, change an exported function's signature in the fork (for example, add a required parameter), and open a PR to A's repo.
3. **Expect:** the run waits for approval ("first-time contributor"). As A, approve it. This is GitHub's own protection; DiffWatch adds nothing here.
4. **Expect, in the run:**
   - a `::notice::` that says the PR is from a fork and the report is in the job summary only;
   - the job summary holds the full report, with the BREAKING finding;
   - no Check Run named DiffWatch and no comment on the PR;
   - the job is green. With `fail-on-breaking: 'true'` set instead, the job is red and logs the error "no Check Run could carry it".
5. **Expect, in the job's "Set up job" log:** `GITHUB_TOKEN Permissions` shows read-only values, even though the workflow asks for `checks: write` and `pull-requests: write`.
6. **Check the code that ran:** the log line "Download action repository 'tusharrr5/diffwatch@…'" names A's pinned SHA, not anything from B's fork.
7. **Malicious input:** as B, push a commit to the PR that adds a file named `` src/a`b.ts `` exporting a function whose signature then changes, and that sets `.diffwatch.yml` to `entryPoints: 5`.
8. **Expect:**
   - **The config:** the run uses the **base** commit's `.diffwatch.yml` (decision #47), so B's broken file changes nothing. The report lists `.diffwatch.yml` under "Untraced" as a changed non-JS file. A PR can't change the settings it is analyzed with.
   - **The path:** it appears inside a double-backtick code span, ``` ``src/a`b.ts#…`` ```, and the rest of the job summary renders normally. This was checked locally with the CLI on 2026-12-08; on GitHub it is not checked yet.

**Pass:** every "Expect" above holds.

## M2. Token without write permissions (Dependabot-like)

**Needs:** only account A.

1. In a test repo, set the workflow's `permissions:` to just `contents: read`.
2. Open a PR that changes an exported signature.
3. **Expect:**
   - two `::warning::` lines: one for the Check Run (status 403, "Give the workflow `checks: write`") and one for the comment ("`pull-requests: write`");
   - the job is green and the job summary has the report.
4. Set `fail-on-breaking: 'true'` and push again. **Expect:** the job is red with "no Check Run could carry it".

**Pass:** both "Expect" steps hold.

## M3. Stale run does not overwrite a newer comment

**Needs:** only account A.

1. Remove the `concurrency` block from the test repo's workflow.
2. Push two commits to a PR within a few seconds: first one that adds a breaking change, then one that reverts it.
3. **Expect:**
   - both runs post a Check Run, each on its own commit;
   - the comment ends up describing the second commit, whichever run finished last;
   - the earlier run's log says `comment stale`.

**Pass:** all three hold.

## M4. "Not useful?" links

**Needs:** a browser. Do not submit anything during this test.

1. On a public test repo's PR comment, click a "Not useful?" link.
2. **Expect:** a new-issue form on `tusharrr5/diffwatch`, with:
   - the title `Not useful: <path>#<name>`;
   - a body naming the finding, its severity and rules, and the PR URL.
3. Do the same on a **private** repo's PR comment.
4. **Expect:** the title is `Not useful: <kind> finding <12 hex chars>`, and the body contains no file path, symbol name, repo name or PR link. Clicking the same finding's link on a later push shows the same 12 characters.
5. Close the tab without submitting.

**Pass:** both forms match exactly.
