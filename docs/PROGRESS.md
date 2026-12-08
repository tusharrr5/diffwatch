# Progress

Status of each task in [COMPLETION_PLAN.md](COMPLETION_PLAN.md). Statuses: `pending`, `in progress`, `verified` (checked by tests or by hand, with the evidence below), `blocked` (needs Tushar; the reason is given).

A new session should read this file first, then the plan. **Everything below is committed locally on `main` and not pushed.**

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
| A11 Actions pinned to SHAs | done, **not verified on GitHub** | `f9e4825` | SHAs read with `git ls-remote` (checkout v5.1.0, setup-node v5.0.0, action-setup v6.1.1). The YAML parses locally. Only a CI run proves the pins resolve, and that needs a push |
| A12 Build in CI | done, **not verified on GitHub** | `f9e4825` | Same: needs a push |
| A14 Fork-PR test procedure | written | (this commit) | `docs/MANUAL_TESTS.md` M1–M4. **None run** |
| A13 Resource limits / partial analysis | pending | | Not started: needs a design for what "partial" means in the report |

### Open questions for Tushar

1. **`fixtures/expected/plugin-change.json`:** the untraced reason pins `may load changed file src/plugins/greeter.ts`, with the path as plain text. Every other path in a report is now in a code span (decision #57). Changing the expected file to `` `src/plugins/greeter.ts` `` is a format change, not a fix to make a test pass. Under the project's rules, it needs your OK.
2. **`.diffwatch.yml` changes:** they show as "non-JS file changed, untraced". They change which exports count as public for every later PR, so `global impact` might fit better, like `tsconfig.json`. That adds a file to the list in CLAUDE.md, so it needs your OK.

## Gated

| Task | Status | Waiting for |
|---|---|---|
| Push these commits, and check CI with the pinned actions | blocked | Tushar's OK to push |
| Phase 2b GitHub App | blocked | CLAUDE.md scope change; App registration; hosting |
| Phase 3 benchmark tooling | blocked | approval for StrykerJS, madge and dependency-cruiser (and scope) |
| Phase 4 risk score | blocked | CLAUDE.md scope change; Phase 3 data |
| Phase 5 website and launch | blocked | approval to publish |
| Phase 6 AI explanations | blocked | scope; provider; cost |
| Manual tests M1–M4 | blocked | M1 needs a second GitHub account; M2–M4 need a push first |
| Study exercises | Tushar's to do | |
| Developer guide (`docs/DEVELOPER_GUIDE.md`) | pending | No gate; next task after this hardening |
