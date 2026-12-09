# Progress

Status of each task in [COMPLETION_PLAN.md](COMPLETION_PLAN.md). Statuses: `pending`, `in progress`, `verified` (checked by tests or by hand, with the evidence below), `blocked` (needs Tushar; the reason is given).

A new session should read this file first, then the plan. See "Resume here" for what is pushed.

## Baseline

- **Status:** verified (2026-12-08, `dbd1ddb`).
- **Commands:** `pnpm typecheck`, `pnpm build`, `pnpm test` (331 passed, 17 files) and `pnpm audit --prod` (no known vulnerabilities).
- **Findings:** A1–A14 in the plan.

## Phase 2a hardening

**After all of it (2026-12-08, `f9e4825` + docs):** typecheck and build pass, **359 tests in 18 files** pass, `pnpm audit --prod` finds no known vulnerabilities, and no file in `fixtures/expected/` changed.

| Task | Status | Commit | Evidence |
|---|---|---|---|
| A1 Safe code spans | verified | `097007e` | `test/markdown.test.ts` (7 tests) and a template-literal test in `contracts.test.ts`. Run by hand with the CLI on a scratch repo with `` src/a`b.ts `` and template literal return types: each one stays inside one span. Decision #57 |
| A1 Feedback links built from findings, not a regex | verified | `cdf7b92` | Test "still finds the heading when the id needs a longer code fence" |
| A3 Missing permission becomes a warning | verified by unit test | `cdf7b92` | 2 publish tests; the real GitHub behaviour is manual test M2 (not run) |
| A4 Retries, backoff, retry-after, 30 s timeout | verified by unit test | `cdf7b92` | 8 `gitHubApi` tests with fetch faked |
| A5 No stale comment | verified by unit test | `cdf7b92` | Publish test "a newer commit was pushed meanwhile"; on GitHub: M3 (not run) |
| A6 fail-on-breaking kept without a Check Run | verified by unit test | `cdf7b92` | `keepGate` tests |
| A7 Private-repo feedback has no names | verified by unit test | `cdf7b92` | Test "private or unknown repo"; a real click is M4 (not run). Decision #55 |
| A8 Feedback id length cap | verified | `cdf7b92` | Test "caps a very long id" (URL under 2,000 characters) |
| A2, A9, A10 Entry points | verified | `81f1cbd` | Tests Z1–Z3. Corpus before/after on the same 26 clones: 21→23 of 26 fully mapped, failures 9→4, **8 of 1,488 mappings changed, 0 lost**, all 8 checked by hand (docs/benchmark.md, third run). Decision #58 |
| A11 Actions pinned to SHAs | verified | `f9e4825` | CI run 48022156062 on `f000afb`: the log shows "Download action repository" for each pinned SHA (checkout v5.1.0, setup-node v5.0.0, action-setup v6.1.1). In `action.yml` they run only inside the Action, so that use waits for M2/M3 |
| A12 Build in CI | verified | `f9e4825` | CI run 48022156062: `pnpm build` passed on Node 20 and 24, followed by 359 tests |
| A14 Fork-PR test procedure | written | (this commit) | `docs/MANUAL_TESTS.md` M1–M4. **None run** |
| A13 Resource limits | verified locally | `5d3ae68` | `test/limits.test.ts` (12 tests): limits checked before parsing; real worker threads stopped by a 1 ms timeout and a 16 MB heap; CLI exit 3; Check Run never green. Effect measured at 23 s / 4.0 GB with defaults, 89 s with all files parsed (docs/benchmark.md). Decision #61. Not run on a GitHub runner yet |

### Approved and done (2026-12-08)

- `.diffwatch.yml` is global impact (config still read from base): fixture `config-change`, expected report written first. `e01154a`, decision #60.
- `plugin-change.json`: the path is now in a code span. The diff is one line, formatting only. `e01154a`.
- CLAUDE.md "Current phase" updated, with the study checkpoint gating releases. CLAUDE.md is excluded from git on this machine (`.git/info/exclude`), so it is updated on disk only.

### Earlier open questions (resolved above)

1. **`fixtures/expected/plugin-change.json`:** the untraced reason pins `may load changed file src/plugins/greeter.ts`, with the path as plain text. Every other path in a report is now in a code span (decision #57). Changing the expected file to `` `src/plugins/greeter.ts` `` is a format change, not a fix to make a test pass. Under the project's rules, it needs your OK.
2. **`.diffwatch.yml` changes:** they show as "non-JS file changed, untraced". They change which exports count as public for every later PR, so `global impact` might fit better, like `tsconfig.json`. That adds a file to the list in CLAUDE.md, so it needs your OK.

## Phases after 2a (approved 2026-12-08)

| Task | Status | Evidence |
|---|---|---|
| Phase 3 benchmark | **done (bounded)** | Methodology before results; three held-out rounds, all published. `heldout2`: **does not hold up** (P 0.675). Final `heldout3` (frozen `9040902`): **holds up** on P 0.978 [0.958, 0.989] and R 0.982 [0.964, 0.997], but only 37.6% of claims could be judged, and 3 of 6 repos are flagged. Hand checks: 26 real misses (alias exports, workspace subpaths), 0 wrong confirmed claims, 6 oracle errors. Q3b injected contract edits: 300 / 300 correct (simple function edits only). No further held-out round (registration) |
| Fixes after `heldout2` | done | decisions #70–#73; re-scored as development data (`b9f1fb0`). All 7 named misses fixed |
| Phase 3 audit items | done | vitest related and BugsJS are excluded with reasons (methodology); runtime and memory in A13 and Q5; test impact via the confirmed-tests variant. The final mutation run is under "Resume here" |
| Phase 2b GitHub App (local) | **verified locally** | `a8f4535`, `d229d50`, `b32a530`, decision #75. 25 end-to-end and unit tests against a fake GitHub on Node 22.13+ (skipped on Node 20). Entry point smoke-tested as a process. Deployment files in `deploy/`, guide in `docs/APP.md`. **Not run against real GitHub; Docker image not built** |
| Phase 4 risk | **done** | `4d8cbb1`, decision #76. Q6 registered first: AUC 0.783 [0.730, 0.832], +0.169 over size alone; bands coarse (83% medium) |
| Phase 5 site and gallery | **built, not deployed** | `afb4fac`, decision #77. 5 gallery PRs picked by a rule fixed beforehand; every number links to its raw result (test). Community files and CHANGELOG |
| Phase 6 AI explanations | **core done; provider blocked** | `6547fc6`, decision #78. Grounding check and privacy guard, tested with fakes. The Anthropic provider needs `@anthropic-ai/sdk`, a new production dependency, which needs Tushar's OK |
| Security | **audited** | `docs/THREAT_MODEL.md`, `docs/SECURITY_AUDIT.md`: no open critical or high finding; 4 fixed, 2 accepted, 2 low open |
| Sandbox runs at a pinned SHA | verified (2026-12-08) | basic run, M2 and M3 pass; M4 private partly verified. See docs/MANUAL_TESTS.md |
| Study exercises (release checkpoint) | **Tushar's to do** | `docs/DEVELOPER_GUIDE.md` E1–E6, X1–X4. Gates any release |

## Final closure and release verification (2026-12-09)

All verified on this machine (macOS, Node 24.11.1) unless marked otherwise.

| Item | Status | Evidence |
|---|---|---|
| Security review: H1–H3, M1–M4 | verified | each with a test written first; `docs/SECURITY_REVIEW_FINAL.md` |
| M2 remainder: snapshot in a child process | verified | `8553f2a`, decision #79, `test/snapshotChild.test.ts` |
| Low, informational and suspected findings | verified or accepted | `d6725dc`, `640a8cc`, `6db92f6`; table in the review with beta and public blockers |
| Mutation testing, final run | verified | `23d07e4`: 1,796 mutants, strict 77.9%, Stryker 80.1% (39 timeouts); Q4 |
| Full suite on an idle machine | verified | 615 of 615, three runs in a row, about 49 s each |
| Container (Colima profile `diffwatch`, 2 CPU, 8 GB) | verified | `deploy/verify-container.sh`: 31 of 31 checks; CPU throttling measured (99% at `--cpus 1`, 200% without); base image pinned by digest (`8f085c5`) |
| Fresh clone of `8f085c5` | verified | frozen install; one vitest (5.1.2); typecheck; build; 615 of 615; site build identical; `pnpm pack`; install from the tarball reproduces 5 expected reports; `pnpm audit` (all and prod): none; production-only install runs the CLI and the App |
| Website | verified live at https://diffwatch.tusharbhojwani.tech (2026-12-09): 8 files identical to the build, 54 in-page links and 26 GitHub links resolve, HTTPS enforced, phone layout; earlier, locally: | reproducible build; 69 internal links resolve; CSP on all 6 pages, no scripts; phone dark and desktop light; keyboard focus |
| Launch materials | written | `docs/launch/`, `docs/INSTALL.md`; not published |
| Node 20 | verified remotely only | CI run 48318957490: 589 pass, 26 App tests skipped (they need Node 22's SQLite); Node 20 is not installed on this machine |
| Action changes of L8 on GitHub | not verified | they run only in a workflow on a PR (the dogfood workflow) |
| Compose file | not verified | the Compose plugin is not installed; the script uses `docker run` with the same limits |

**Observations, not blockers:**
- One timing-sensitive App test run failed once in 26 runs while Stryker loaded the machine; its output wasn't captured. Not seen in any of the later runs.
- `pnpm audit` in `bench/tools` (Stryker, dev only, never shipped) reports 6 moderate issues in `qs` and `minimatch`.
- The npm tarball has no `files` list: 1.3 MB, including fixtures and benchmark results, and no secrets. Relevant only when publishing to npm.

## Needs Tushar (one list)

Nothing here can be done for you. Each line says why. The exact steps, URLs, commands and expected results are in [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md).

**Blocking a release:**
1. **The study checkpoint** (CLAUDE.md): the core exercises, explained back and rewritten by you, then marked in this file by you.
2. **Manual tests:**
   - M1 fork PR (needs a second GitHub account);
   - the M2 job summary (one look);
   - M4 feedback links (a browser click).
3. **Enable private vulnerability reporting** (a repository setting).
4. **Approve the release:** `v0.2.0-rc.1`, then `v0.2.0` and moving `v0`.

**Blocking the App going live:**
5. Register the App, create its key and secret, and install it on the sandbox.
6. A genuine App analysis.
7. Hosting: paid, your decision.

**Optional:**
8. ~~Website on the custom domain~~ done 2026-12-09: https://diffwatch.tusharbhojwani.tech, domain verified, HTTPS enforced.
9. A live AI check: costs API credits.
10. A second labeler for Q3.

## Resume here

- **Branch:** `main`, pushed and in sync with `origin/main` after this session (see `git log -1`).
- **State:** every phase of the authorized roadmap is built. What remains needs Tushar (list above). The next stage is deployment and real user testing, not new features.
- **Commands to resume:** `pnpm install --frozen-lockfile && pnpm typecheck && pnpm build && pnpm test`; container: `colima start --profile diffwatch --cpu 2 --memory 8 --disk 20`, then `DOCKER_CONTEXT=colima-diffwatch deploy/verify-container.sh`.
- **Benchmark commands:**
  - `node bench/consumers.mjs heldout3`;
  - `node bench/contracts.mjs heldout3`;
  - `node bench/risk.mjs zod hono`;
  - mutation: `bench/tools/node_modules/.bin/stryker run bench/stryker.final.config.json` (about 2 hours on an M2; run it alone).
