# Progress

Status of each task in [COMPLETION_PLAN.md](COMPLETION_PLAN.md). Statuses: `pending`, `in progress`, `verified` (checked by tests or by hand, with the evidence below), `blocked` (needs Tushar; the reason is given).

A new session should read this file first, then the plan. Commits up to `f000afb` are pushed (2026-12-08); later commits are local until pushed.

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
| Phase 3 benchmark | in progress | Methodology fixed before results (`b527427`); scripts frozen before the held-out run (`a1da832`). Held-out consumer tracing: precision 0.994, recall 0.986, on 30 commits and 232 findings, with 33% of claims not judgeable. madge and dependency-cruiser: about 0.08 / 0.39. Mutation score 75.6% overall; `paths.ts` raised from 44% to 94% and `polarity.ts` from 62% to 96% (strict 81%) by new tests. See docs/BENCHMARK_RESULTS.md. Bench tools isolated in `bench/tools` (decision #62) |
| Fixes found by the benchmark | done | decision #63 (by-name reach beats a whole-module one; ky), decision #64 (`import()` types; xstate) |
| Fresh held-out set (`heldout2`) | **done: does not hold up** | Registered `04cdb03`, eligibility `28e2668`. Micro P 0.675 [0.611, 0.770], R 0.952 [0.845, 0.986], coverage 96.8%; confirmed-only P 0.826. arktype is 94% of FPs (whole-module, re-exports in files with code). 7 real misses (fp-ts namespace initializers, cause unknown; mobx `import = require`). See docs/BENCHMARK_RESULTS.md |
| Phase 3 open items | to do | namespace precision (zod: 469 FPs), a larger labeled contract set (Q3), surviving mutants in compare/signature/variance/buildGraph |
| Phase 2b GitHub App (local, simulated) | to do | |
| Phase 4 risk score | to do | |
| Phase 5 website and gallery (not deployed) | to do | |
| Phase 6 opt-in AI explanations | to do | |
| Sandbox runs at a pinned SHA | verified (2026-12-08) | `main` pushed with Tushar's OK (`f000afb..2fa4936`); CI run 48105293126 green, with 398 tests on Node 20 and 24. Sandbox pinned to `2fa4936…`: the basic run, M2 and M3 pass; M4 private is partly verified. See docs/MANUAL_TESTS.md, "Results" |
| Manual tests still open | blocked | M1 (needs a second GitHub account; a private-repo route is in docs/MANUAL_TESTS.md); M4 (a browser click). M3 with the stale run finishing last: **pass** on 2026-12-09 at `04cdb03` (runs 48177635766, 48177575666) |
| Study exercises (release checkpoint) | Tushar's to do | `docs/DEVELOPER_GUIDE.md` E1–E6, X1–X4 |

## Resume here

- **Branch:** `main`. `origin/main` is at `2fa4936`; local commits after it: `git log origin/main..main` (`3a26602`, `c7c0ac0`, and the 2026-12-09 commits).
- **2026-12-09 work, in order:**
  1. Namespace usage analysis (decision #65) and barrel detection (#66), committed in `c7c0ac0`. Dev set, same oracle, frozen-vs-new build: precision 0.352 -> 0.946, recall 0.974 unchanged.
  2. Oracle fixes (methodology change 8): directory imports, workspace packages through TypeScript's own resolver, shadowing ambient declarations; an opt-in `preconstruct-dev` tier; coverage and bounds in every result. `bench/unjudged.mjs` uses the oracle's resolver.
  3. Flaky tests: `retry: 0`, a JSON record per run (`test-results/`), CI artifact on failure, `scripts/repeat-tests.mjs` (decision #67). **10 repeated full runs on 2026-12-09, under load (a benchmark ran alongside): 0 failures, 28-30 s each.** Slowest test: the fixture-SHA build, 6.6-7.5 s against a 20 s timeout. The 2026-12-08 failure did not reproduce; a recurrence will now leave its names and messages.
  4. M3 race review: the head is read right before the comment write; duplicate comments resolve to the oldest (decision #68).
- **Next:** results doc update and commit; 10 repeated test runs; push and CI; M3 "older run finishes last" trial on sandbox PR #3 (a `[slow]` commit sleeps before DiffWatch); fresh held-out evaluation (criteria and freeze committed first); then Phases 2b, 4, 5, 6.
- **Decided 2026-12-09:** Tushar approved decision #69 (confirmed namespace tests name the export), `e96ab9f`. Dev recall 0.790 -> 0.995. Next fixes to look at, measured on dev: the fp-ts `RM.elem` miss, `import x = require()` namespaces, re-exports in files with code.
- **Benchmark commands:** `pnpm build && pnpm --dir bench/tools install --ignore-scripts`, then `node bench/consumers.mjs dev|heldout` (`ORACLE_TIER`, `DIFFWATCH_CLI`, `RESULT_SUFFIX` env vars) and `node bench/filelevel.mjs dev|heldout`. Mutation testing: `bench/tools/node_modules/.bin/stryker run bench/stryker.config.json` (about 35 min).
- **Commands to resume:** `pnpm install && pnpm typecheck && pnpm build && pnpm test`, then read `docs/COMPLETION_PLAN.md` and this file.
