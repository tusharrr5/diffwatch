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

### M1 without making anything public (prepared 2026-12-09)

The private sandbox can host M1, so no repository has to be made public:

1. **As A (browser):** `tusharrr5/diffwatch-sandbox` → *Settings → Collaborators* → add account B with **Read** access. Read is enough to fork; it gives no write access to A's repo.
2. **As A:** *Settings → Actions → General* → under *Fork pull request workflows in private repositories*, tick **Run workflows from fork pull requests**, and leave **Send write tokens to workflows from fork pull requests** and **Send secrets** unticked. If your account doesn't show this section, stop and tell Claude: the test then needs a public repo, which needs your approval.
3. **As B:** accept the invitation, fork the sandbox, then follow M1 steps 2 to 8 above, in the fork.
4. **Afterwards, as A:** remove B as a collaborator and untick the fork setting again.

Claude can't do steps 1 to 4: they need a second account and the repository's settings pages. Claude can read the runs afterwards (`gh run view`) and record the results.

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

## Results

Run on 2026-12-08 in `tusharrr5/diffwatch-sandbox` (private), with the workflow pinned to `tusharrr5/diffwatch@2fa4936879a48998f38285097e37d38433f077ff`. Each run's log shows "Download action repository" for that SHA.

| Test | Result | Evidence |
|---|---|---|
| Basic run (PR #1) | **pass** | Run 48105787096. Check Run `neutral`, "1 breaking · 0 possibly breaking · 0 non-breaking". The sticky comment was updated in place (same comment id). The finding matches the expected one (`formatPrice` gained a required `currency`; `src/cart.ts` affected; `test/cart.test.ts` to run) |
| M1 fork PR | **not run** | Needs a second GitHub account |
| M2 read-only token (PR #2) | **pass** | Run 48106050873: green, with two `::warning::` lines (Check Run → `checks: write`, comment → `pull-requests: write`). The comment's 403 came from the head-SHA lookup: `contents: read` alone can't read the PR. Run 48106217700 with `fail-on-breaking: 'true'`: red, with "no Check Run could carry it". **Not verified:** the job summary's content, which the API doesn't return. To check it: open https://github.com/tusharrr5/diffwatch-sandbox/actions/runs/48106050873 (the *Summary* page, below the job list) and confirm the report is there with the BREAKING `formatPrice` finding |
| M3 stale run (PR #3) | **pass, one ordering** | Commit `f268d8d` (breaking) was pushed. `f796d8d` (revert) was pushed while the first run was `in_progress`. Run 48108159929 on `f268d8d`: Check Run `neutral` on its own commit, log `comment stale`. Run 48108210344 on `f796d8d`: Check Run `success`, comment updated, and the comment shows `f796d8d`. In this trial the stale run finished **first**; the case where it finishes last was not exercised. A first attempt was invalid: GitHub started no run for the first of two pushes 3 s apart |
| M3 stale run finishes **last** (PR #3), 2026-12-09 | **pass** | Workflow pinned to `04cdb03` (decision #68) with a step that sleeps 150 s for commits marked `[slow]` (sandbox `81c3b4f`). `5b51ab6` (breaking, `[slow]`) pushed at 04:03:01 IST, `737e759` (revert) at 04:03:23. Run 48177635766 on `737e759` finished at 22:33:47Z: Check Run `success`, `comment updated`. Run 48177575666 on `5b51ab6` slept 150 s and finished **last**, at 22:35:56Z: Check Run `neutral` (1 breaking) on its own commit, log `comment stale`. The PR has one DiffWatch comment; its footer names `737e759`, last updated at 22:33:44Z, so the older run did not touch it |
| M4 private link (PR #1) | **partly verified, from the API** | The comment's link has the title `Not useful: function finding 2f253be0fa8d`. Its body has no path, symbol, repo or PR link. Not clicked in a browser; the "same 12 characters on a later push" check was not done |
| M4 public link | **not run** | Needs a public test repo (making one public needs approval) |

The sandbox PRs #2 and #3 were left open as evidence. Closing them is safe once these results are accepted.
