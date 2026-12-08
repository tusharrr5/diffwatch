# Completion plan

This plan takes DiffWatch from v0.1.1 to a tool teams can rely on. It follows the project's hard rules: read-only analysis, deterministic output, expected reports written before code, one small commit per step. Progress is tracked in [PROGRESS.md](PROGRESS.md).

## Baseline (audited 2026-12-08, commit `dbd1ddb`)

What was actually run, not what was reported:

| Check | Result |
|---|---|
| `pnpm typecheck` | pass |
| `pnpm build` | pass |
| `pnpm test` | 331 tests in 17 files, all pass (20.6 s) |
| `pnpm audit --prod` | no known vulnerabilities |
| Lint / format | **no linter or formatter is configured** |
| Git | `main` clean and equal to `origin/main`; tags `v0`, `v0.1.0`, `v0.1.1` |

### Audit findings

Severity: **H** = gives wrong or misleading output, or a security gap. **M** = fails in a realistic case. **L** = hardening.

| # | Area | Finding | Sev |
|---|---|---|---|
| A1 | Report | Text that came from the analyzed code goes into Markdown code spans without escaping. A template literal type (`` `id-${string}` ``) or a dynamic `` import(`./${x}`) `` contains backticks, which end the span early and break the rest of the comment. A crafted file path can inject arbitrary Markdown into a comment posted by the bot. | H |
| A2 | Entry points | `@date-fns/tz` `./date` maps to the package's root `src/index.ts`. The corpus only counts *whether* a file was found, so wrong mappings like this one are not measured. | H |
| A3 | Action | A token without `checks: write` (a Dependabot PR, or a workflow without the `permissions:` block) makes the job fail with a 403. The report is in the job summary, but the job is red and the comment step never runs. | M |
| A4 | Action | No retry on GitHub 5xx, 429, secondary rate limits or network errors, and no request timeout: one hung request can hold the job for up to the runner's 6-hour limit. | M |
| A5 | Action | A slower run for an older commit can finish after a newer one and overwrite the comment with a stale report. The `concurrency` block in the docs prevents most of this, but users may leave it out. | M |
| A6 | Action | With `fail-on-breaking: 'true'`, if the Check Run can't be posted, the breaking-change gate silently disappears. | M |
| A7 | Feedback | For a private repo, the prefilled "Not useful?" issue still contains the finding id, which includes the private file path and symbol name. It goes to a public tracker if the person submits without editing it. | M |
| A8 | Feedback | The finding id is put into the URL with no length cap, and file paths can be long (up to 4 KB). | L |
| A9 | Entry points | A nested shim `package.json` (redux-toolkit `query/package.json` → `../dist/query/…`) can't be mapped, because targets that start with `../` are never rebased onto the parent folder. | L |
| A10 | Entry points | A target such as `./date/mini.ts` is never tried under `src/` with its folders kept (`src/date/mini.*`), and a `.ts` target never falls back to a hand-written `.js` with a `.d.ts` next to it. | L |
| A11 | Supply chain | Third-party actions are pinned by moving tag (`@v5`, `@v6`), not by commit SHA, in `action.yml` and the workflows. Users of the Action inherit this. | L |
| A12 | CI | CI runs `typecheck` and `test` but not `build`, and has no lint, format or package-content check. | L |
| A13 | Resource limits | There is no limit on analysis time or memory, so a huge PR has no "partial analysis" mode. | M (open) |
| A14 | Fork PRs | Read-only handling is unit-tested but has never run on a real fork PR. | open, needs a second GitHub account |

Checked and found sound:
- User-supplied refs go through `rev-parse --verify --end-of-options`, and only the resulting SHAs reach later git calls.
- Every git call uses `execFileSync` with an argument array, never a shell.
- Paths are passed after `--` or on stdin.
- `.diffwatch.yml` is parsed as data, unknown keys are rejected, and the `yaml` package caps alias expansion.
- Symlinks in the analyzed repo are read as blobs, never followed.
- The Action never checks out, installs or runs the PR's code.

## Gates: what needs Tushar before it can start

These are not engineering decisions, so they are not made here:

1. **CLAUDE.md scope.** CLAUDE.md lists phases 2–6 under "Roadmap (later phases, don't build yet)" and says study mode follows Phase 1. Building Phase 2b or later needs Tushar to update the "Current phase" section. Until then, work stays on hardening what is already released (Phase 2a), plus learning material.
2. **External accounts:** registering the GitHub App, and a second GitHub account to open a real fork PR.
3. **Dependencies:** StrykerJS, madge, dependency-cruiser, a linter or formatter, and any web-server framework each need a yes first.
4. **Paid infrastructure:** hosting for the App and a database.
5. **Anything public:** pushes, releases, tags, the website, announcements.
6. **Study checkpoint:** the exercises in the developer guide are Tushar's to do. Nothing here may mark them done.

## Phases

Each phase lists its acceptance criteria, what it depends on and its risks.

### 2a. Harden the released Action (no gate: improves what is already released)

Steps:
1. **A1:** escape every code span in the report and build the feedback links from findings, not by parsing the text.
2. **A3–A6:** typed GitHub errors, bounded retries with backoff, a timeout per request, the stale-head check, the permission fallback, and keeping the fail-on-breaking gate.
3. **A7–A8:** private repos get a stable hash instead of names in feedback links; length cap.
4. **A2, A9, A10:** general entry-point fixes, measured with the corpus before and after, including a list of every mapping that changed.
5. **A11–A12:** pin actions to commit SHAs; add a build step to CI.
6. **A14:** a written step-by-step test procedure for a real fork PR.

- **Acceptance:** a regression test for each finding, written before its fix. Full suite, typecheck and build pass. The corpus shows no mapping that newly became wrong. Every changed mapping is listed and checked by hand.
- **Depends on:** nothing external, except the fork PR run (A14).
- **Risk:** entry-point rules interact, so the corpus diff is the safeguard.

### Study material (no gate: CLAUDE.md asks for it)

- Write `docs/DEVELOPER_GUIDE.md` covering each module: problem, internals, input/output, algorithms, trade-offs, limits, an example, interview questions and rewrite exercises. Trace one real PR (ky #801) end to end.
- **Acceptance:** every claim in it matches the code, checked by running the example commands.
- **Risk:** it goes stale as code changes, so it links to files and decisions instead of copying code.

### 2b. GitHub App (gated: scope, account, hosting)

Planned design, for review before any code:
- **Single process:** a Node HTTP server, a persistent job queue in SQLite, and one worker pool. No microservices.
- **Repository abstraction:** a `Snapshot` interface. The current git reader is one implementation; a GitHub-API reader (trees and blobs by SHA) is the other.
- **Shared tests:** the same fixture suite runs against both readers, and the reports must be equal.
- **Webhooks:** HMAC-SHA256 over the raw body, compared with `timingSafeEqual`; the `X-GitHub-Delivery` id is used for deduplication; body size limit; event allowlist.
- **Jobs:** keyed by (installation, repo, PR, head SHA); idempotent; a newer head cancels or suppresses older work; bounded retries.
- **Tokens:** short-lived installation tokens, never stored on disk.
- **Acceptance:** webhook, lifecycle and isolation tests; equal reports from both readers on every fixture; a deployment guide with a cost estimate.
- **Risk:** GitHub API rate limits on large repos, so tree and blob fetches need caching keyed by SHA.

### 3. Benchmark (gated: dependencies; the dataset work itself can start)

- **Labels:** a labeled dataset of real merged PRs, split into a development set and a held-out evaluation set. Labels are written before DiffWatch runs on them, with the reasoning for each.
- **Metrics:** precision, recall and F1 per stage (contracts, consumers, tests, public/internal label), with ambiguous cases counted separately.
- **Other tools:** StrykerJS on `src/contracts` and `src/graph`. Compare with `vitest related`, madge and dependency-cruiser on the same tasks they actually do: which files depend on X, and which tests to run.
- **BugsJS:** check whether it fits first. It measures bug-fixing commits, not contract changes, so it may not apply.
- **Acceptance:** `docs/BENCHMARK_METHODOLOGY.md`, `docs/BENCHMARK_RESULTS.md`, scripts that reproduce them, and raw JSON. No metric is published without its sample size.
- **Risk:** labeler bias, so a second labeler is needed for a sample (Tushar).

### 4. Risk score (gated: scope; needs Phase 3 data)

- A transparent baseline first: a weighted sum of signals the engine already has, with each contribution shown.
- A learned model only if held-out data shows it does better, using time-based splits so no future information leaks in.
- **Acceptance:** calibration on held-out PRs is documented; the score is shown with its uncertainty and never as "safe".

### 5. Website, gallery, launch material (gated: anything public)

- A static site built from recorded reports (no server), a gallery of public PRs with links and licenses, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, issue and PR templates, and a changelog.
- **Acceptance:** every number on the site links to raw results; no testimonials and no unsupported claims.

### 6. AI explanations (gated: scope, provider, cost)

- Opt-in only. The model only rewords findings; its output is a schema that references finding ids, and anything not traceable to a finding is dropped.
- Private code is not sent by default, and with no key the tool works exactly as it does without AI.

### Throughout

- **Security:** `docs/THREAT_MODEL.md` and `docs/SECURITY_AUDIT.md`, started with the 2a findings above.
- **Performance:** profile before optimizing; resource limits that report a partial analysis (A13).
- **Final:** an adversarial review and `docs/FINAL_COMPLETION_REPORT.md`, once the gated phases have actually been built. Writing that report now would describe work that does not exist.
