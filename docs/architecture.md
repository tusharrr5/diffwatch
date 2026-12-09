# Architecture

DiffWatch compares two git refs of a local TS repo and reports which exported contracts
changed, who depends on them, and which tests to run. It only reads files from git's object
store; it never checks out, installs or runs the analyzed repo.

```
diffwatch analyze --repo <path> --base <ref> --head <ref> [--json]
```

## Pipeline

```
            ┌──────────────┐  FileChange[]   ┌─────────────────┐  TouchedExport[]  ┌──────────────────┐
 base, head │ 1 Diff (git) │ ──────────────► │ 2 Symbols       │ ────────────────► │ 3 Contracts      │
 ─────────► │ diff.ts      │                 │ changedExports  │                   │ compare.ts       │
            └──────────────┘                 └─────────────────┘                   └────────┬─────────┘
                    │ base/head Snapshot (all code files in memory)                          │ ChangedExport +
                    ▼                                                                        │ ContractChange[]
            ┌──────────────────┐   ImportGraph   ┌─────────────────┐  Reach[]  ┌─────────────▼──────┐
            │ 4a buildGraph    │ ──────────────► │ 4b consumers    │ ────────► │ 5 tests + status   │
            │ (base snapshot)  │                 │ (first hop)     │           │ (file-level walk)  │
            └──────────────────┘                 └─────────────────┘           └─────────┬──────────┘
                                                                                         │ Finding[]
                                                            analyze.ts ──► sortReport ──► 6 text.ts / json.ts
```

| Stage | File(s) | Takes | Returns |
|---|---|---|---|
| 1 Diff | `src/git/diff.ts` | repo, base SHA, head SHA | `FileChange[]` (paths, status, changed line ranges, category) |
| | `src/git/readAtRef.ts` | repo, SHA, paths | file text via one `git cat-file --batch` |
| | `src/git/categorize.ts` | a path | `source` / `test` / `global` / `untraced` / `docs` |
| | `src/repo/testFiles.ts` | repo, base SHA | `isTest(path)`: path rules + globs read (as text) from vitest/vite/jest/ava config and `package.json` |
| | `src/repo/glob.ts` | a glob | a RegExp (small subset of glob syntax, no dependency) |
| | `src/repo/config.ts` | repo, SHA | `.diffwatch.yml` settings; `entryPoints` replace package.json's entry points (decision #47) |
| | `src/repo/entryPoints.ts` | repo, SHA, code files | one `Package` per package.json: its entry points (`exports`, `main`, `types`, subpath patterns like `./utils/*`) mapped to source files, plus name and subpaths for imports by package name (decisions #34, #39, #43). `sourceGuesses` turns one build-output path into an ordered list of source files to try, most literal first (decisions #49, #50) |
| | `src/repo/snapshot.ts` | repo, SHA | in-memory ts-morph `Project` of every JS/TS file, using the repo's tsconfig |
| 2 Symbols | `src/symbols/declarations.ts` | a SourceFile | exports + private helpers with line spans |
| | `src/symbols/changedExports.ts` | `FileChange`, file at base/head | `TouchedExport[]` (lines touched, appeared/disappeared, changed helper, or *indirect candidate*: uses a touched same-file export); for each, which same-file exports it uses, and which of those as a *value* rather than only in a type) |
| | `src/symbols/tokens.ts` | declaration nodes | code tokens without comments/whitespace |
| | `src/symbols/augmentations.ts` | a file's text | its `declare global` / `declare module '...'` blocks; is it a script; the text with those blocks blanked |
| 3 Contracts | `src/contracts/signature.ts` | a declaration | `Signature` (function / object / value) and its printed text; anything callable is read from the checker's call signature, incl. type predicates |
| | `src/contracts/polarity.ts` | base snapshot, isTest | `PolarityMap`: is each exported type an input, output, both or unknown |
| | `src/contracts/variance.ts` | position + old/new types | widened/narrowed/equivalent/unrelated, and the severity table |
| | `src/contracts/compare.ts` | `TouchedExport[]` of one file | `ChangedExport` + `ContractChange[]`, severity from a fixed table; a second pass adds **indirect** findings for same-file exports that use a changed one |
| 4 Consumers | `src/graph/resolve.ts` | snapshot, packages | `(fromFile, specifier) → file` using TypeScript's resolver; imports by package name (`zod/v4`) fall back to the repo's package.json `exports` (decision #39) |
| | `src/graph/buildGraph.ts` | base snapshot, packages | `ImportGraph`: edges by target, barrels (incl. import-then-export entry files, decision #66), dynamic imports, and a cached `usageOf`; `import { x }` + `export { x }` becomes a re-export edge (decision #44) |
| | `src/graph/consumers.ts` | graph, export | `Reach[]`: files that reach the export, with the path and a `usage` (confirmed / re-exports / potential / whole-module / unresolved; decisions #65, #72). `import B = require()` is a namespace import (#71). Carries the member path through namespaces (`z.core.memoizer`) |
| | `src/graph/namespaceUsage.ts` | a file, a binding (or an `import()` call) | access chains of the binding, and how they classify for one member path (decision #65) |
| | `src/graph/paths.ts` | paths | distance, stable key, "better path" order |
| | `publicPathOf` in `src/graph/consumers.ts` | graph, export, entry files | the re-export path to an entry point → finding is `public`, else `internal` |
| | `visibilityInFile` in `src/analyze.ts` | one file's contract results | upgrades `internal` to `public` (with `publicThrough`) for exports a public export names in its types; decides which mention-only findings stay shown (decision #37) |
| 5 Tests | `src/impact/tests.ts` | graph, direct importers | test files reached, nearest first; `analyze.ts` marks the ones that import the changed export by name (`importsChangedName`), and those rank first |
| | `src/impact/nameMatch.ts` | test file, changed export and file | `isColocated`: the file's own test (`X.test.ts` beside `X.ts`) ranks second (decision #45); `nameMatch`: a shared word ranks third (decision #40) |
| | `src/impact/status.ts` | a reach, its FileChange | `needs-review` / `updated-in-pr` |
| 6 Report | `src/report/sort.ts` | `Report` | the same report, every list in its documented order |
| | `isCovered` in `src/analyze.ts` | one file's built findings | hides a `uses-changed-export` cascade whose every file and test is already listed by a real change it uses (decision #41) |
| | `src/report/text.ts`, `json.ts` | `Report` | Markdown-friendly text (top 5 tests + "+N more"; Hidden sections for mention-only and covered findings) / JSON (every test, `hiddenMentionOnly`, `hiddenCovered` and `addedExports` ids) |
| | `src/report/markdown.ts` | any text | `code()`: a code span that stays closed whatever the text holds (backticks, line breaks). Every type, path and import expression in a report goes through it (decision #57) |
| Glue | `src/analyze.ts` | repo, base, head | the full `Report` |
| | `src/cli.ts` | command-line flags | prints the report; exit 2 on errors |

All shared data shapes are in `src/types.ts`.

## Resource limits (decision #61)

| File | Takes | Does |
|---|---|---|
| `src/limits.ts` | caller overrides | the five limits and their measured defaults; `LimitExceeded` |
| `src/repo/snapshot.ts` | repo, SHA, limits | reads sizes with `git ls-tree -l` first. Refuses a snapshot over the file-count or code-size limit; leaves files over the size limit unparsed and lists them in `skipped` |
| `src/analyze.ts` | | turns `LimitExceeded` into `incompleteReport()`; keeps skipped changed files out of the contract comparison; adds a `file-size` entry to `incomplete` |
| `src/isolated.ts`, `src/analyzeWorker.ts` | AnalyzeOptions | runs `analyze()` in a worker thread with a heap cap and a timer; a stopped worker becomes an incomplete report (`timeout` or `memory`); real errors still throw |

The CLI and the Action call `analyzeIsolated()`. Tests call `analyze()` directly; only `test/limits.test.ts` starts workers, from the built `dist/`, which the test setup builds.

## Key data-flow facts

- **Two snapshots, one graph.** Base and head are both loaded (stage 2 and 3 need both versions of a file), but the import graph is built only from **base**: that's where the code that depended on the old contract lives (decision #9, #23).
- **Tests are decided once, from base.** `loadTestMatcher` runs before stage 1; the same `isTest` is used to categorize changed files, to keep tests out of consumers, and to pick tests in stage 5.
- **Variance needs one program.** Before stage 3, `analyze.ts` adds each changed file's base text to the head program (`addBaseCopy` in `snapshot.ts`), so old and new types can be compared with `isTypeAssignableTo`. All copies are added first, so the head program is rebuilt once. The copies exist only in ts-morph's in-memory file system, never on disk. A copy has its augmentation blocks blanked, and scripts get no copy, so old declarations can't merge into head types (decision #32).
- **The checker is used only on changed exports.** Building the program parses every file, but types are only asked for the exports stage 2 flagged. No `findReferences`.
- **Determinism** comes from: sorted file lists, sorted graph edges, a total order on paths (`paths.ts`), and one final `sortReport`.

## Testing

| Test file | Covers |
|---|---|
| `test/fixture.test.ts` | the fixture repo itself (tags, one commit per change, stable SHAs, TS version pin) |
| `test/expected.test.ts` | the spec files (SHAs, sort order, summary counts, distances) |
| `test/git.test.ts` | stage 1 |
| `test/symbols.test.ts` | stage 2 |
| `test/contracts.test.ts` | stage 3, on the fixture and on small before/after snippets |
| `test/graph.test.ts` | stage 4, incl. renaming re-exports, namespace imports, cycles |
| `test/impact.test.ts` | stage 5 |
| `test/variance.test.ts` | polarity of fixture types, the variance table |
| `test/testFiles.test.ts` | test-file detection: globs, reading runner configs |
| `test/augmentations.test.ts` | finding augmentation blocks, script detection, blanking without moving lines |
| `test/analyze.test.ts` | end to end: every `fixtures/expected/<tag>.json` matches exactly; repeated runs are byte-identical |

- `fixtures/sample/` holds a tiny TS project (`base/`) and one folder per known change (`changes/<tag>/`).
- `fixtures/sample/scenarios/<tag>/{before,after}/` holds changes that need extra code to exist *before* the change (a test in a new folder, a same-file dependent). Each gets a setup commit `<tag>-before` and its expected report compares against that, so the shared `base` never changes.
- `fixtures/build-fixture.sh` turns it into a git repo with deterministic SHAs; `test/global-setup.ts` runs it into a temp folder before tests.
- `fixtures/expected/<tag>.json` is the exact report DiffWatch must produce for `--base base --head <tag>`. These were written before the analyzer and are the spec.
- **CI** (`.github/workflows/ci.yml`): on every push and pull request, GitHub Actions runs `pnpm install --frozen-lockfile`, `pnpm typecheck` and `pnpm test` on Node 20 and 24. The fixture script pins its own git identity and dates, so the SHAs match on CI too.

## Running it

```bash
pnpm install
pnpm build
pnpm diffwatch analyze --repo <path-to-repo> --base main --head my-branch
```

Design choices and their reasons: see `docs/decisions.md`.

Real-world results (ky, 8 merged PRs) and the problems they exposed: see `docs/benchmark.md`.

## `diffwatch surface` (decision #46)

A second, smaller command that reuses stages 1–4's loaders without any diff: `src/surface.ts` loads one snapshot, the packages (`entryPoints.ts`) and the graph, then reports per package each published subpath → source file(s), the unmapped subpaths, and the number of public files (entries plus everything they re-export). `src/report/surfaceText.ts` formats it. The packaging corpus (`bench/corpus.json`, `scripts/corpus.mjs`) runs it on many libraries.

## GitHub Action (Phase 2a, decision #51)

Wraps the same pipeline for pull requests. Nothing in the analysis changes; only the input (commits fetched by the Action) and the output (GitHub API calls) are new.

| Step | File | Takes | Does |
|---|---|---|---|
| 1 | `action.yml` | `pull_request` event | refuses other events; builds DiffWatch from the action's own ref (`--ignore-scripts`); `git init` + `git fetch` of base and head into an empty folder (no checkout); finds the merge base |
| 2 | `src/action/main.ts` | env vars from step 1 and GitHub | runs `analyzeIsolated()` and `formatText()`, appends the report to the job summary, detects fork PRs (read-only token) |
| 3 | `src/action/publish.ts` | Report, its text, PR context, a `GitHubApi` | pure decisions: Check Run conclusion and title, comment body with the hidden marker, which existing comment to edit, cutting text to GitHub's limit; then one Check Run, and one comment create-or-update unless a newer commit was pushed meanwhile. A missing permission becomes a warning; `keepGate` fails the job when fail-on-breaking has no Check Run to carry it (decision #56) |
| 3b | `src/action/feedback.ts` | a finding, the PR (public repos only) | the "Not useful?" link that `formatText`'s `afterHeading` puts under each finding heading of the comment: a prefilled issue on DiffWatch's repo; private repos get a hashed reference instead of names (decisions #53, #55) |
| 4 | `src/action/github.ts` | API URL, repo, PR number, token | the REST calls (create check run; list, create and update comments; the PR's head commit) with Node's `fetch`: 30 s timeout per request, up to 3 tries on network errors, 5xx and rate limits; failures are a `GitHubError` (decision #56) |

`.github/workflows/diffwatch.yml` runs the Action on this repo's own PRs with `uses: tusharrr5/diffwatch@main`, so a PR can never change the code that analyzes it.

## GitHub API snapshots (decision #74)

The App has no checkout. `src/github/snapshot.ts` rebuilds both commits of a PR as real git objects in a local bare store, then hands that store to the unchanged pipeline. Stages 1–6 can't tell the difference.

| Step | File | Does |
|---|---|---|
| 1 | `src/github/rest.ts` | one REST client for the Action and the App: timeouts, retries, rate limits, size caps |
| 2 | `src/github/snapshot.ts` | the merge base (compare), each commit's root tree (recursive), then the blobs it needs: one tarball when many are missing, single blobs when few are |
| 3 | `src/github/tar.ts` | reads the tarball in memory (pax and GNU long names, symlinks), never writing by entry name |
| 4 | `src/github/gitObjects.ts` | writes blobs, trees and a commit as loose objects. Each blob's SHA must match, and each rebuilt tree's SHA must match GitHub's, or the snapshot is refused |

The report is produced on the local commits; the real SHAs are written back into it. Tests check that all 30 fixtures give the same report through the API as through local git.

## GitHub App (Phase 2b, decision #75)

One Node process (`src/app/main.ts`) with three parts and a SQLite file:

| Part | File | Does |
|---|---|---|
| Webhook server | `src/app/server.ts`, `webhook.ts` | `POST /webhook`: size cap, HMAC check on the raw bytes, event allowlist, delivery dedup, then queue or cancel. `/healthz`, `/readyz` |
| Job store | `src/app/store.ts` | jobs keyed by (repository, PR, head SHA); supersession; claims with leases; per-installation running and queued limits; crash recovery |
| Worker | `src/app/worker.ts` | for each job: a scoped token (`auth.ts`), an in-progress Check Run, the snapshot in a child process, the analysis in another, a supersession check, then `publish()` from the Action |
| Snapshot process | `src/app/snapshotRunner.ts`, `snapshotChild.ts` | one child process per snapshot (decision #79): gets the repository-scoped token on stdin, builds the API snapshot, returns it as JSON; killed at the deadline, on cancellation or over the memory limit, so the server's event loop never does the heavy work |
| Analysis process | `src/app/runner.ts`, `analysisChild.ts` | one child process per analysis: heap limit, timeout, memory watchdog, an environment with no secrets; reads the store with git and returns the report as JSON |

Logs are JSON lines with secrets redacted (`log.ts`); settings come from the environment (`config.ts`). Deployment: `deploy/`, `docs/APP.md`. Threats and defences: `docs/THREAT_MODEL.md`.

## Risk heuristic (Phase 4, decision #76)

`src/risk/assess.ts`, behind `--risk`, runs after the report is complete:
- `changeStats` uses `git diff --numstat`, and `fileHistory` uses `git log` from the base commit backwards;
- `scoreRisk` is pure: it turns the signals into points, a level, and the guards (incomplete is unknown; blind spots keep it above low);
- contract breaks stay in the findings and are only counted next to the score.

## AI explanations (Phase 6, decision #78)

`src/explain/grounded.ts` is not part of the pipeline: nothing in stages 1–6 calls it. Given a finished report and a provider, it:
1. sends the facts of breaking findings (never file contents), and only for repositories known to be public;
2. checks every returned sentence against its finding's facts, dropping what doesn't match.

No provider is wired in yet (it needs the SDK dependency approved).

## Static site (Phase 5, decision #77)

`site/record.mjs` runs the CLI on the gallery commits and stores trimmed reports in `site/reports/`. `site/build.mjs` turns those files and the benchmark summaries into `site/dist/`, with no git, network or analysis. `site/render.mjs` holds the escaping and the link-every-number rule, and is unit-tested.
