# DiffWatch v0.2.0 (draft release notes)

**Not released.** These notes are for a `v0.2.0-rc.1` pre-release first, then `v0.2.0`, each only after the study checkpoint and an explicit approval (`docs/RELEASE_CHECKLIST.md`, items 13 and 14).

## Upgrading

- **`@v0` users** get this release automatically once `v0` is moved to it. Pin `@v0.1.1` to stay on the old one.
- **Report format:** findings gain usage labels (`re-exports`, *may use it*, *whole module*, *unknown*), and CommonJS exports are listed as not compared. Scripts that parse `--json` should accept the new optional fields `usage`, `usageDetail` and `explanations`.
- **No existing CLI flag or Action input changed.** The Action gains two optional inputs: `ai-explanations` and `anthropic-api-key`.

## New

- **GitHub App (self-hosted).**
  - Reads pull requests through the GitHub API: no clone, no checkout.
  - Verifies every file against GitHub's tree hashes.
  - Analyzes in resource-limited child processes, and posts one Check Run and one comment per pull request.
  - **Tested locally against a simulated GitHub; not yet run against real GitHub traffic.** Setup: `docs/APP.md`, `docs/DEPLOYMENT.md`.
- **`--risk`:** an explained review-risk level from change size and spread, confirmed reach, untested breaks and file history. On 277 historical zod and hono changes it ranked later-fixed changes with AUC 0.783 [0.730, 0.832], against 0.614 for size alone. It is a ranking signal, not a probability.
- **`--explain` and the Action's `ai-explanations`:** off by default, and for public repositories only.
  - A language model may reword the findings' facts, never file contents.
  - Any sentence it can't trace to a finding is replaced by the report's own wording.
  - Without a key, nothing is sent.
- **Usage labels:** whether each affected file confirmed-uses the changed export, only re-exports it, or may use it through a namespace.
- **Resource limits:** `--timeout`, `--max-memory` and `--max-file-size`. A report that hit one says so and exits with code 3.

## Fixed (security review, all with regression tests)

- A NUL byte or a `-diff` attribute could make git hide a `.ts` file's contract changes.
- A file name with a line break could shift file contents onto other files.
- Workflow-command injection through text in Action warnings.
- App:
  - crash recovery, duplicate Check Runs, dropped webhook redeliveries;
  - unbounded downloads per pull request;
  - a snapshot blocking the server;
  - uninstall races.

Details: `docs/SECURITY_REVIEW_FINAL.md`, which also lists the accepted residual risks.

## How well it works, and the limits

- **Final held-out benchmark** (six open-source repositories, 60 commits, rules registered before the run): precision 0.978 and recall 0.982 for "which files use the changed export".
  - **Only 37.6% of the claims could be checked** by the independent oracle. The rest are imports across workspace packages.
- **Contract severity:** 300 of 300 correct on injected single-function edits. That is not a measure of every kind of change.
- **Known gaps:**
  - a value exported under a second name through a namespace;
  - subpaths into workspace packages without an `exports` field;
  - declaration merging into global interfaces;
  - CommonJS `module.exports` and `export =`, which are reported as not compared.

Full results: `docs/BENCHMARK_RESULTS.md`.

## Sources

`CHANGELOG.md`, `docs/BENCHMARK_RESULTS.md`, `docs/SECURITY_REVIEW_FINAL.md`, `docs/decisions.md` (#72–#79).
