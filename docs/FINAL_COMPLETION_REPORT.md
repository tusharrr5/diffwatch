# Final completion report

The state of DiffWatch at the end of the roadmap authorized on 2026-12-08, written on 2026-12-09.
- Every claim points to a commit, a test, a CI run or a raw result. Anything not checked is under "Not verified".
- Human steps: [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md). Progress: [PROGRESS.md](PROGRESS.md).

**Release status: no new release has been made.** The last release is `v0.1.1` (2026-12-06), and `v0` points to it. The next one waits for the study checkpoint (checklist item 13) and an explicit approval (item 14).

## How to read the states

| State | Meaning |
|---|---|
| **verified** | Built, tested, and checked against the real thing: GitHub, a real repository, a real container |
| **verified locally** | Built and tested, but only against fakes or on one machine |
| **verified remotely** | Checked only in GitHub Actions |
| **partial** | Works, with a named gap |
| **externally blocked** | Needs an account, a registration, money or a decision that isn't the engineer's |
| **optional** | Not needed for a release |

There are no readiness percentages: a state plus its evidence says more than a number.

## Features

| Feature | State | Evidence |
|---|---|---|
| Analysis engine (Phase 1) | **verified** | 30 fixture reports, expected files written before the code; benchmark rounds on real repositories |
| CLI | **verified** | released in `v0.1.1`; 615 tests; installed from the packed tarball, it reproduces 5 expected reports exactly |
| GitHub Action (Phase 2a) | **verified** for same-repo PRs (sandbox runs); fork PRs **externally blocked** (M1 needs a second account) | `docs/MANUAL_TESTS.md` |
| Action hardening of L8 | **verified locally** (unit tests, git config through the environment checked locally); not yet run on GitHub | `640a8cc` |
| GitHub App (Phase 2b) | **verified locally**: 36 App tests against a simulated GitHub, and the container checks. Real GitHub use is **externally blocked** (registration, hosting) | `test/app.test.ts`, `docs/APP.md` |
| Container image | **verified** in Colima (arm64): 31 of 31 checks, including kernel limits, an out-of-memory kill, crash recovery and the analysis inside the image; CPU throttling measured | `deploy/verify-container.sh`, `8f085c5` |
| Single App process per data volume | **partial:** documented; a fixed `container_name` and host port stop a second copy on one host. Not enforced across hosts | `docs/DEPLOYMENT.md` |
| Benchmark (Phase 3) | **verified**, with stated limits | [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md) |
| Mutation testing | **verified**: strict 77.9% | Q4, `bench/results/mutation/mutation-final.json` |
| Risk heuristic (Phase 4) | **verified**, as a ranking | Q6 (decision #76) |
| Website (Phase 5) | **published** with GitHub Pages at https://tusharrr5.github.io/diffwatch/; the custom domain `diffwatch.tusharbhojwani.tech` waits for its DNS record (checklist step 10) | reproducible; 69 internal links; CSP on 6 pages, no scripts; phone and desktop, dark and light, keyboard |
| AI explanations (Phase 6) | **verified locally** with a mocked API; live use **optional** (costs credits) | decision #78 |
| Security review | **verified**: H1–H3 and M1–M4 fixed, each with a test written first; the rest fixed or accepted with reasons | [SECURITY_REVIEW_FINAL.md](SECURITY_REVIEW_FINAL.md) |
| Release checklist | **done** | 14 steps; step 5 done locally |
| Launch materials | **written, not published** | `docs/launch/`, `docs/INSTALL.md` |
| Version | `0.1.1` in `package.json`; **0.2.0 proposed** | checklist item 14 |

## What the measurements say

All numbers come from `bench/results/`; BENCHMARK_RESULTS.md explains their limits.

- **Who uses a changed export** (`heldout3`: 6 repos, 60 commits, rules registered first):
  - precision 0.978 [0.958, 0.989]; recall 0.982 [0.964, 0.997].
  - **Only 37.6% of claims could be judged;** 2,708 claims across workspace packages could not. If every unjudged claim were wrong, precision would be 0.368. The thresholds apply to the judged subset only.
- **The earlier held-out set did not hold up** (precision 0.675). It is now development data.
- **Contract severity:** 300 of 300 on **injected** single-function edits only.
  - All 50 slate cases ran with an incomplete report.
  - Types, interfaces and classes rest on 32 real PRs with one labeler.
- **File-level tools** on the same commits: precision 0.138, recall 0.652, with all their answers scored.
- **Risk:**
  - AUC 0.783 [0.730, 0.832], against 0.614 for size alone;
  - a ranking, **not a calibrated probability**;
  - the label is a proxy.
- **Mutation testing** (1,796 mutants at `69bf937`):
  - strict killed-only 77.9%; Stryker's 80.1% counts 39 timeouts, some from machine load;
  - weakest: `consumers.ts` 70.0%, `namespaceUsage.ts` 70.5%;
  - 94 mutants in untested code.
- **Known analysis limits:**
  - CommonJS `module.exports`/`export =` (reported as not compared);
  - namespace re-aliasing (`export { nullType as null }`);
  - workspace subpaths without `exports`;
  - declaration merging into global interfaces.

## Verification at the final commit

- **Tests:** 615 of 615 (32 files): three runs on an idle machine and one in a fresh clone, Node 24.11.1.
- **Fresh clone:**
  - frozen install; a single vitest 5.1.2; typecheck; build;
  - site build identical to the working copy's;
  - `pnpm pack` and an install from the tarball;
  - `pnpm audit` (all and production): no known vulnerabilities;
  - a production-only install runs the CLI and the App.
- **Container:** 31 of 31 checks; base image pinned.
- **CI at `4f54cc9`** (run 48318957490): Node 24, 615 of 615 pass; Node 20, 589 pass and 26 are skipped. The skipped tests are the App's SQLite tests: the App needs Node 22.13+, the CLI and Action need Node 20.

## Residual risks (accepted, with reasons in the security review)

- The analysis child shares a uid with every tenant's stores: a **public** multi-tenant App would need per-job isolation.
- The snapshot child holds the repository-scoped token for up to its 180 s deadline.
- An out-of-order `pull_request` event for an older head can supersede the newest head's job. Publishing stays safe, but the newest head may wait for the next push.
- The memory watchdog polls; the hard ceiling is the container's cgroup limit (verified with an OOM kill).
- L3: the own-comment check matches any bot's comment that starts with the marker.
- L6: up to 9 token-request tries.

## Not verified

- **The App against real GitHub:** registration, webhooks, tokens, rate limits, load.
- **A genuine fork PR** (M1), the **M2 job summary**, and the **feedback links in a browser** (M4).
- **The AI layer with a real model.**
- **Cross-package consumer claims** (62% of `heldout3` claims).
- **The website on a real host.**
- **The compose file** (no Compose plugin here; the script checks the same limits with `docker run`).
- **Node 20 locally** (only in CI).

## Recommended version

**0.2.0**, first as `v0.2.0-rc.1`. It adds the App, `--risk`, `--explain` and usage labels; changes the report's labels; adds two optional Action inputs; and changes no existing flag or input.
