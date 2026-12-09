# Final completion report

The state of DiffWatch at the end of the roadmap authorized on 2026-12-08, written on 2026-12-09 at commit `69bf937`.
- Every claim points to a commit, a test, a CI run or a raw result. Anything not checked is under "Not verified".
- Human steps are in [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md); progress is in [PROGRESS.md](PROGRESS.md).

**Release status: no new release has been made.** The last release is still `v0.1.1` (2026-12-06), and `v0` points to it. The next release waits for the study checkpoint (checklist item 13) and an explicit approval (item 14).

## How to read the states

| State | Meaning |
|---|---|
| **verified** | Built, tested in CI, and checked against the real thing (GitHub, a real repository) |
| **verified locally** | Built and tested, but only against fakes or on one machine |
| **built, not deployed** | Finished, deliberately not made public |
| **partial** | Works, with a named gap |
| **running** | A measurement in progress; the result will be filled in |
| **not done** | Not built or not run |

There are no readiness percentages: a state plus its evidence says more than a number.

## Features

| Feature | State | Evidence |
|---|---|---|
| Analysis engine: diff, symbols, contracts, consumers, tests, report (Phase 1) | **verified** | 30 fixture reports, each expected file written before the code; benchmark rounds on real repositories |
| CLI (`diffwatch analyze`, `--json`, limits, `--risk`) | **verified** | released in `v0.1.1`; 595 tests at `69bf937` |
| GitHub Action (Phase 2a) | **verified** for same-repo PRs; **partial** for forks | sandbox runs: basic, M2 read-only token and M3 stale run all pass (MANUAL_TESTS.md); a genuine fork PR (M1) not run |
| "Not useful?" feedback links | **partial** | the private link is checked from the API, not clicked; the public link not run (M4) |
| GitHub App (Phase 2b) | **verified locally** | `test/app.test.ts` (29 tests) against a fake GitHub; never registered or run against real GitHub |
| API snapshots (the App reads PRs via REST) | **verified locally** | equal to local git on all 30 fixtures (`test/apiSnapshot.test.ts`) |
| Container image and deployment config | **partial** | the checks in `deploy/verify-container.sh` were tested against a local App process; the image itself was never built (no Docker daemon was running) |
| Benchmark (Phase 3) | **verified**, with stated limits | [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md); methodology committed before each result |
| Mutation testing | **running** | final run at `69bf937` in progress at the time of writing; the earlier score was 75.6% (Q4) |
| Risk heuristic (Phase 4) | **verified**, as a ranking | Q6, registered before the run (decision #76) |
| Website and gallery (Phase 5) | **built, not deployed** | `site/`, `test/site.test.ts`; byte-identical rebuilds; checked at phone and desktop widths, dark and light, by keyboard; the Pages workflow runs on manual dispatch only |
| AI explanations (Phase 6) | **verified locally**; opt-in | decision #78; `test/explain.test.ts` with a mocked API; grounding check and fallback; never called with a real key |
| Security review | **done**; criticals and highs fixed | [SECURITY_REVIEW_FINAL.md](SECURITY_REVIEW_FINAL.md): H1–H3, M1–M4 and L2 fixed, each with a test written first; lows and part of M2 open |
| Release checklist | **done** | [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md): 14 human steps, blocking separated from optional |
| Version, changelog, release notes | **partial** | CHANGELOG "Unreleased" is current; the version is still `0.1.1`; 0.2.0 is recommended (checklist item 14) |
| Launch materials (demo script, LinkedIn and community drafts, portfolio text, resume bullets) | **not done** | wait until the release decision |

## What the measurements say

All numbers come from `bench/results/`. BENCHMARK_RESULTS.md explains their limits, and they are not quoted here without them.

- **Who uses a changed export** (`heldout3`: six repos, 60 commits, rules registered before the run):
  - precision 0.978 [0.958, 0.989]; recall 0.982 [0.964, 0.997].
  - **Only 37.6% of claims could be judged.** The other 2,708 claims are imports across workspace packages, which the oracle cannot resolve without installing anything. If every unjudged claim were wrong, precision would be 0.368. The thresholds apply to the evaluated subset only.
- **The earlier held-out set (`heldout2`) did not hold up** (precision 0.675). Its misses led to decisions #70–#73, and it is now labelled development data.
- **Contract severity** (Q3b): 300 of 300 correct, on **injected** single-function edits only.
  - All 50 slate cases ran with an incomplete report: slate's 3.8 MB vendored yarn file is over the size limit. The changed function was still analysed in each.
  - Types, interfaces and classes rest on Q3's 32 real PRs, labelled by one person.
- **File-level tools** (madge, dependency-cruiser), same commits: precision 0.138, recall 0.652.
- **Risk** (Q6, 277 zod and hono changes):
  - AUC 0.783 [0.730, 0.832], and +0.169 [0.092, 0.249] over size alone.
  - **The AUC is a ranking measure, not a calibrated probability:** a `high` change is not "82% likely to be fixed".
  - The label is a proxy, and 83% of changes land in `medium`.
- **Known analysis limits:**
  - CommonJS `module.exports` and `export =` are reported as not compared (decision #73);
  - a value re-exported under a second name through a namespace (`export { nullType as null }`: 16 misses in io-ts);
  - subpaths into a workspace package without an `exports` field (10 slate misses);
  - declaration merging into a global interface.

## Defects found and fixed in the release-candidate work

| Defect | Fix |
|---|---|
| H1: a NUL byte or a `-diff` attribute made git treat a `.ts` file as binary, hiding its contract changes | `904ead5` |
| H2: a job left `running` by a crash blocked its installation | `7ef607c` |
| H3: a file name with a newline shifted file contents onto the wrong files | `904ead5` |
| L2: file names were read as git pathspecs | `904ead5` |
| M3: AI text could hide a link inside a backtick run | `94efae2` |
| M4: a refused webhook delivery was remembered, so its redelivery was dropped | `6a48dbf` |
| M1: a crash could leave two Check Runs for one job | `c910936` |
| M2: no bound on what one PR could make the App download | `69bf937` (in part; see open items) |
| AI: the CLI said "nothing sent" when a request had been attempted | `38dee12` |
| Site: an unwrapped URL and a cramped risk table at phone width | `7544e37` |
| Docs: the backup command needed `sqlite3`, which the image lacks | `0991f44` |

## Open items (known, not fixed)

- **M2 remainder:** tar parsing, SHA-1 hashing and per-file diffing still run on the App's main thread.
- **Low and informational findings** in SECURITY_REVIEW_FINAL.md.
- **Benchmark improvements 7–9** (BENCHMARK_RESULTS.md): alias exports, workspace subpaths, unmeasured cross-package claims.
- **The base image is not pinned by digest** (checklist item 5).

## Verification at `69bf937`

- **Tests:** 595 of 595 locally (30 files). One earlier full run under heavy machine load timed out in one fixture test; that test passed alone in 3.8 s, and the next full run passed (noted in SECURITY_REVIEW_FINAL.md).
- **CI:** run 48292409672, green on Node 20 and Node 24.

## Not verified

- **The App against real GitHub:** registration, webhooks, tokens, rate limits, load.
- **The Docker image:** never built here.
- **A genuine fork PR** (M1) and the **feedback links in a browser** (M4).
- **The AI layer with a real model** (needs a key and credits).
- **Cross-package consumer claims** (62% of `heldout3` claims).
- **The website on a real host** (not deployed).

## Recommended version

**0.2.0.** Before 1.0 a minor version may change the report format. This release:
- adds the App, `--risk`, `--explain` and usage labels;
- changes the report's labels;
- adds two optional Action inputs (`ai-explanations`, `anthropic-api-key`) and changes no existing CLI flag or Action input.

Release order: a `v0.2.0-rc.1` pre-release first, then `v0.2.0` and moving `v0`. Each step needs an explicit approval (checklist item 14).
