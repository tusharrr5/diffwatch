# Benchmark methodology

This document fixes **how** DiffWatch is measured. Each part was written before the results it governs: the first version of this file (git history) predates the first scored run. Changing a rule after seeing results must be recorded under "Changes", with the reason. Results are in [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md). Raw outputs are in `bench/results/`.

## What is measured, and against what

| # | Question | Ground truth | Status |
|---|---|---|---|
| Q1 | **Consumer tracing:** for a changed export, does DiffWatch list exactly the files that use it? | An oracle: the TypeScript language service's `findReferences`, run on the base commit | automated, this file |
| Q2 | **File-level tools on the same task:** how do madge and dependency-cruiser do at Q1? | the same oracle | automated, this file |
| Q3 | **Contract changes:** is each changed export's severity right, and are changed contracts missed? | human labels, written before running DiffWatch | partly done (32 PRs in docs/benchmark.md); a larger labeled set is open |
| Q4 | **Test quality:** do the tests catch wrong behaviour in the core modules? | mutation testing (StrykerJS) on `src/contracts` and `src/graph` | automated |
| Q5 | **Resource use:** time and peak memory | `/usr/bin/time -l` | measured (docs/benchmark.md) |

**Not measured here, on purpose:**
- **`vitest related`:** it loads the target repo's `vitest.config.*`, which means running that repo's code. The project's hard rules forbid that for analyzed repos, so it is not run.
- **Whether a listed test would fail:** finding that out also means running the repo's tests.
- **BugsJS:** see "BugsJS" below.

## Q1: consumer-tracing oracle

For each finding DiffWatch reports on a PR:

1. Load every code file at the **base** commit (same filter as DiffWatch: JS/TS extensions, not under `node_modules`) into an in-memory TypeScript language service. The root `tsconfig.json` `compilerOptions` are used, with `allowJs`. Files come from `git cat-file`; nothing is checked out.
2. Find the export's declaration in its file and call `findReferences` on its name.
3. **Oracle set:** every file with at least one reference, except:
   - the origin file itself;
   - references that are only part of a re-export (`export { x } from`, `export *`). Those are barrel files, which DiffWatch reports as path steps, not consumers.
4. **DiffWatch set:** the finding's `consumers`, plus its `tests` with `importsChangedName: true`. Those tests import the export themselves; tests reached through other files are a different claim (decision #6).
5. Per finding:
   - **TP:** in both sets;
   - **FP:** only in DiffWatch's set;
   - **FN:** only in the oracle's.

   Precision and recall are **micro-averaged** over all findings of a set: summed TP, FP and FN.

**Known oracle blind spots**, counted separately and not as DiffWatch errors:
- **Imports by package name** (`import { x } from 'zod'` inside zod's own repo). The oracle resolves them only through `node_modules`, which isn't loaded. A DiffWatch consumer whose import specifier is a bare package name and that the oracle misses is counted as **oracle-unresolvable**, not FP.
- **Files that couldn't be parsed** by either side.

**Independence:** the oracle shares TypeScript's module resolver with DiffWatch (`src/graph/resolve.ts`). It does **not** share the graph walk, barrel handling, name tracking or the use/re-export distinction, which are what Q1 tests. A resolver bug common to both would not show up here.

## Q2: file-level tools

For the same findings, on the same base commit:
- The base tree is written to a temporary folder with `git archive | tar -x`. That puts files on disk, but no hook, install or script runs.
- madge and dependency-cruiser compute **who imports the origin file directly**. Both parse only; neither runs the repo's code. No config of the analyzed repo is loaded except `tsconfig.json`, which is needed for path aliases.

The file-level answer is scored against the same oracle set. This is the comparison that is fair to them: "if this export changed, which files are affected?" is the question a file-level tool is used to answer, and its answer is the importers of the file.

## Selecting PRs: fixed before running

- **Development set:** repos already used to tune DiffWatch, so their results are not evidence of generalization:
  - `sindresorhus/ky`;
  - `colinhacks/zod`;
  - `honojs/hono`.
- **Held-out set:** repos DiffWatch's analysis was never tuned on. The packaging corpus used them for entry-point mapping only:
  - `trpc/trpc`;
  - `TanStack/query`;
  - `statelyai/xstate`.
- **Commits, per repo:** walk the first-parent history of the default branch backwards from the newest commit on or before **2026-12-01**. Take the first **10** commits that meet both conditions:
  - (a) they change at least one `.ts`/`.tsx` file that is not a test;
  - (b) DiffWatch reports at least one finding with base = the commit's first parent.

  Condition (b) is selection on DiffWatch's output. It is valid for Q1, which measures consumers *given* a finding, and it is the reason Q1 says nothing about missed contract changes (Q3).
- **No exclusion after scoring.** Every commit selected this way is scored, including ones where DiffWatch does badly. A commit is dropped only if the oracle crashes or a git object is missing. Each drop is listed with its error.

## BugsJS

BugsJS (Gyimesi et al., ICST 2019) is a set of bugs from 10 JavaScript server-side projects, each with a buggy and a fixed version and the tests that expose the bug.
- **What it measures:** whether a tool helps **find or fix a bug**: test failures and fault localization.
- **What DiffWatch measures:** whether a change alters an exported **contract**, and who depends on it.

Most bug fixes change function bodies, not signatures, and the projects are plain JavaScript, where DiffWatch can't read types. Using BugsJS to score DiffWatch would score it on a task it doesn't claim to do. It is **excluded**. One narrower use remains possible: as a source of real body-only changes, to check that DiffWatch calls them `body-only` and doesn't invent contract changes (a false-positive check). That is listed as future work.

## Reproducing

```bash
pnpm build
pnpm --dir bench/tools install --ignore-scripts
node bench/consumers.mjs <set>          # set = dev | heldout; writes bench/results/consumers-<set>.json
bench/tools/node_modules/.bin/stryker run bench/stryker.config.json   # Q4
```

Tool versions: TypeScript 6.0.2 (the root devDependency), madge 8.0.0, dependency-cruiser 18.9.0, StrykerJS 10.1.1. Each results file records the repo SHAs it used.

## Changes

All of these were made while debugging the scripts on the **development** set, before the held-out set was run. None changes how TP, FP or FN are counted.

1. **Added exports are not scored.** An export with status `added` doesn't exist at base, so a base-commit oracle has nothing to compare it with. Such findings are counted per commit (`skippedAdded`).
2. **The walk starts at the remote default branch** (`origin/HEAD`), not the local checkout, which can lag behind it (Hono's did).
3. **Cause labels:** every FP and FN gets a label (`whole-module`, `re-export-in-file-with-code`, `listed-as-whole-module-test`, `other`, `not-listed`). The labels are diagnostic only, so the numbers can be explained. See `causes()` in `bench/consumers.mjs`.
4. **A DiffWatch bug was found and fixed** during this debugging: decision #63, where a test importing the export by name was ranked as namespace-only. This is a fix found on the development set, which is what that set is for. The dev numbers in the results are from after the fix; the held-out numbers are from the frozen code.
5. **After the freeze, `bench/filelevel.mjs` was fixed twice:** both fixes are about loading the tools and matching paths, never about scoring.
   - **Loading:** dependency-cruiser is ESM-only, so it is loaded through its `exports` map, and TypeScript comes from the root package.
   - **Paths:** the temporary folder is now its real path, and `baseDir` is no longer passed. On macOS the temp folder is a symlink, so dependency-cruiser's `resolved` paths climbed across it and matched no file. Its first held-out output was empty (recall 0), which was a setup error, not the tool's answer.
   - **Scoring rule:** the DiffWatch row in Q2 now leaves out claims the oracle can't follow, as Q1 does, and reports them as `diffwatchUnjudged`.
