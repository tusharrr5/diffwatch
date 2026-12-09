# Benchmark methodology

This document fixes **how** DiffWatch is measured. Each part was written before the results it governs: the first version of this file (git history) predates the first scored run. Changing a rule after seeing results must be recorded under "Changes", with the reason. Results are in [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md). Raw outputs are in `bench/results/`.

## What is measured, and against what

| # | Question | Ground truth | Status |
|---|---|---|---|
| Q1 | **Consumer tracing:** for a changed export, does DiffWatch list exactly the files that use it? | An oracle: the TypeScript language service's `findReferences`, run on the base commit | automated, this file |
| Q2 | **File-level tools on the same task:** how do madge and dependency-cruiser do at Q1? | the same oracle | automated, this file |
| Q3 | **Contract changes:** is each changed export's severity right, and are changed contracts missed? | human labels, written before running DiffWatch | partly done (32 PRs in docs/benchmark.md); a larger labeled set is open. Q3b below measures severity on injected edits, without a labeler |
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
- **Imports by package name whose package only publishes build output** (`main: dist/x.js`, no source condition). Workspace packages are linked and resolved by TypeScript (change 8), but built files aren't in git. A DiffWatch claim whose path has an import step the oracle can't resolve is counted as **unjudged**, not FP, and reported with coverage and bounds (change 8).
- **Consumers behind such imports are also missing from the oracle's own set**, so recall in a repo with low coverage can be overstated: a file DiffWatch misses there can't show up as an FN.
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

## Fresh held-out set (`heldout2`, registered 2026-12-09)

The first held-out set (trpc, TanStack Query, xstate) has since informed development: decision #64 came from an xstate miss, and the oracle fixes in change 8 were found on it. It can no longer show how DiffWatch does on code it hasn't seen. This section was committed **before** any DiffWatch run on the new repos, in the same commit as the scripts that score them.

- **Repos:** the first 6 eligible repos, in the order of `bench/heldout2.json` (12 candidates, alphabetical). None of the candidates is in `bench/corpus.json`, the dev set or the first held-out set. **Eligible** (`bench/eligible.mjs`, git metadata and file names only): a root `tsconfig.json`; at least 60% of code files are TypeScript (not `.d.ts`); at least 5 test files. The eligibility output is saved in `bench/results/heldout2-eligibility.json`.
- **Commits:** the same rule as before (`consumer-sets.json` `rule`: before the cutoff, 10 per repo, at most 400 scanned). A repo that yields fewer is reported with what it yielded.
- **Build:** the DiffWatch commit that contains this section. It is recorded in the results (`cli`) and stays fixed for this set. Nothing in DiffWatch is changed because of a `heldout2` result before that result is published. A fix found afterwards is measured on the dev set and listed in "Changes".
- **Oracle:** the strict tier (change 8) is the headline. The `preconstruct-dev` tier is run too and reported next to it.
- **Reported, all of it:**
  - per repo: TP, FP, FN, unjudged, precision, recall, coverage;
  - **micro** (pooled counts) and **macro** (mean of the per-repo values) precision and recall;
  - **95% bootstrap intervals** (`bench/summarize.mjs`: commits resampled within each repo, 2,000 resamples, fixed seed);
  - the bounds if every unjudged claim were wrong, or right;
  - the confirmed-only variant (change 7);
  - the confirmed-tests variant (change 9);
  - madge and dependency-cruiser on the same findings (Q2).
- **Read as holding up** if strict micro precision and recall are both at least 0.90 and both lower interval bounds are at least 0.85. Otherwise the result is reported as **not holding up**, with the causes. Any repo with coverage below 0.70 is flagged: its precision covers less than 70% of what DiffWatch claims there.

## Q3b: contract classification on injected changes (registered 2026-12-09, before any run)

Q3's labeled PRs need a human labeler, and a second one for agreement; that remains open (see the human checklist). Q3b measures the same stage without a labeler. It makes known edits to real exported functions, and the edit itself defines the right answer.

- **Code:** the `heldout3` repos at the Q1 tip (last first-parent commit before 2026-12-01).
- **Functions:**
  - **eligible:** every top-level `export function name(…) { … }` in a non-test, non-`.d.ts` TypeScript file, with one declaration (no overloads), not a default export, and only plain required parameters;
  - **sampled:** sorted by (path, name), every k-th, k = ⌊n / 10⌋, up to 10 per repo.
- **Edits, one synthetic commit each,** made with git plumbing (`hash-object`, a temporary index, `commit-tree`); nothing is checked out or run:

  | Edit | Right answer |
  |---|---|
  | append a required parameter `__dwInjected: string` | `breaking` |
  | append an optional parameter `__dwInjected?: string` | `non-breaking` |
  | remove the `export` keyword | `breaking` |
  | rename the function (declaration only) | `breaking` |
  | insert `void 0;` as the body's first statement | not `breaking` or `possibly-breaking` (`non-breaking` or no finding) |

- **Scored:** the severity of the finding with id `<file>#<name>`, against the right answer. Reported:
  - per edit and per repo: correct / total, with every wrong answer listed;
  - which severity DiffWatch gave instead.
- **What it does not measure:** changes to types, interfaces, classes or return types; real PRs' mix of edits; missed findings in other files. Q3's labeled PRs cover those (32 PRs so far, in docs/benchmark.md).
- **Script:** `node bench/contracts.mjs heldout3`, current build. Output: `bench/results/contracts-heldout3.json`.

## Final fresh held-out set (`heldout3`, registered 2026-12-09)

`heldout2` informed decisions #70–#72 (the fp-ts, mobx and arktype findings), so it is development data now. This is the last held-out evaluation in Phase 3. This section, `bench/heldout3.json` and the scripts that score it were committed **before** any DiffWatch run on these repos.

- **Repos:** three categories chosen to stress what failed on `heldout2`. From each, the first 2 eligible candidates (alphabetical within the category), by the same eligibility rule as `heldout2`:
  - namespace-heavy: io-ts, slate, typebox;
  - monorepos: TanStack/router, TanStack/table, vueuse;
  - re-export-heavy: graphql-js, react-router, pinia.

  None is in the corpus, the dev set, the first held-out set or the six `heldout2` repos that were run. typebox, TanStack/router, TanStack/table, vueuse and pinia were `heldout2` *candidates*, but DiffWatch never ran on them: only their file names were read, for eligibility. `bench/eligible.mjs heldout3` writes `bench/results/heldout3-eligibility.json`, with each repo's tip SHA.
- **Commits:** the `consumer-sets.json` rule, unchanged: before 2026-12-01, 10 per repo, at most 400 scanned.
- **Frozen:**
  - the DiffWatch build is the commit containing this section (recorded as `cli`);
  - the oracle (`bench/consumers.mjs`, strict tier as the headline) is frozen at that commit;
  - the thresholds below are frozen too.

  Nothing in DiffWatch or the oracle changes because of a `heldout3` result before that result is published. After it, there is no further held-out round in Phase 3; later fixes are measured on development data and labelled that way.
- **Reported, all of it:**
  - per repo and micro/macro: TP, FP, FN, unjudged, precision, recall, **F1**, coverage;
  - 95% bootstrap intervals (unchanged method; F1 added);
  - the unjudged bounds;
  - confirmed-only precision (change 7);
  - the confirmed-tests variant (change 9);
  - madge and dependency-cruiser (Q2);
  - analysis wall time per commit (median, slowest) and any incomplete runs (Q5).
- **Read as holding up** if strict micro precision and recall are both at least 0.90 and both lower bounds are at least 0.85, the `heldout2` rule unchanged. Otherwise the result is **not holding up**. A repo with coverage below 0.70 is flagged.
- **Failures, classified by severity** (defined now; hand checks done after scoring and published in full):
  - **High:** a miss where the file really uses the export (checked by hand), or a claim DiffWatch marks *confirmed* that is wrong (checked by hand).
  - **Medium:** a false positive DiffWatch itself marks as not confirmed (`potential`, `whole-module`, `unresolved`). It is an over-approximation the report discloses.
  - **Low:** a `re-exports` claim the oracle counts as a false positive. By decision #72 it is exposure, not a use, and the report says so.
  - **Oracle error:** a hand check shows DiffWatch was right. It **stays counted as a failure** in every number above, and is listed separately.

  Hand checks cover every confirmed FP and every FN when a repo has at most 50 of them. Above that, a deterministic sample: the first 20 by (finding id, file).

## Q6: does the review-risk heuristic rank later-fixed changes higher? (registered 2026-12-09, before any run)

The heuristic (decision #76, `src/risk/assess.ts`) has hand-set points, not fitted ones. The only thing looked at before this registration was one `ky` range, which led to the fix-history signal using a share instead of a count. So `ky` is left out here.

- **Changes:** in `zod` and `hono` (development repos for Q1, never used for risk), the last 200 first-parent, non-merge commits before 2026-06-01. Each is scored as a change from its parent. Commits that change no source file (per the rule in `assess.ts`) are skipped.
- **Label, "fixed later":** a later first-parent commit within 60 days whose subject matches `fix|fixes|fixed|bug|hotfix|revert|regression` touches one of the change's source files. This is a crude, SZZ-like proxy:
  - it counts fixes of older bugs in the same file;
  - it misses fixes that don't say "fix".

  Both directions add noise. It measures whether the files and changes the heuristic flags get fixed more, not whether the change caused a bug.
- **Reported, all of it:**
  - rows per level, with the fixed-later rate;
  - the base rate;
  - AUC of the points against the label;
  - AUC without the history signals (fix-history, churn);
  - AUC of source lines changed alone (the size-only baseline);
  - the difference between points AUC and lines AUC.

  Each with a 95% bootstrap interval (resampling changes, mulberry32 seed 1, 2000 resamples).
- **Read as ranking better than chance** if the lower bound of the points AUC is above 0.5.
- **Read as adding something over size alone** if the lower bound of (points AUC − lines AUC) is above 0.
- **Expected leak, stated now:** fix-history looks at past fixes of the same files, and the label at future ones. Files that get fixed often will score on both. The AUC without the history signals shows how much depends on that.
- **Frozen:** the heuristic, its points and bands, and this script, at the commit containing this section. Whatever the result, the points are not changed to fit it. A changed heuristic is a new version, and must be measured on other repositories.
- **Script:** `node bench/risk.mjs zod hono`. Output: `bench/results/risk-q6.json`.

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
6. **The oracle now asks `findReferences` at every declaration of the export (2026-12-09).** A name declared twice, as `interface $ZodUnion` and `const $ZodUnion`, has two meanings, and `findReferences` only returns references of the meaning at the position it is asked at. Asking at the first declaration alone (the interface) missed every value use, such as `core.$ZodUnion.init(...)` in Zod. Those uses were counted as DiffWatch false positives or missed oracle files. **Every Q1 number published before this change used the old oracle.** The earlier held-out set was re-scored with the fixed oracle against the same frozen DiffWatch build (`a1da832`): see docs/BENCHMARK_RESULTS.md.
7. **The results record which build was scored** (`cli`); `DIFFWATCH_CLI` scores another build against the same oracle, for before/after comparisons. **Each claim's usage** (decision #65) is recorded, and the totals add a **confirmed-only** variant: the same claims minus those DiffWatch itself marks as not confirmed. The definition of TP/FP/FN is unchanged.
8. **The oracle resolves more of the repo by itself (2026-12-09); unjudged claims are reported with coverage and bounds.** Found by classifying every unjudged held-out claim (`bench/unjudged.mjs`, which now uses the oracle's own resolver so the two can't disagree). Three fixes, none of which uses DiffWatch code:
   - **Directory imports.** TypeScript asks `directoryExists('/repo/pkg/src/')` with a trailing slash when it resolves `..` or `./lib/`. The oracle's folder set had none, so every directory import looked unresolvable (75 held-out claims).
   - **Workspace packages.** The oracle links each package in the repo at `/repo/node_modules/<name>`, as a package manager would, and lets **TypeScript's own resolver** pick the file (`exports`, conditions such as `customConditions`, `types`, `main`). No build output is guessed: a package whose entry points name only built files (not in git) stays unresolved. Over-approximation, stated: every package is visible from every file, as with hoisting; a real pnpm install only links declared dependencies.
   - **Shadowing ambient declarations.** The oracle compiles the whole repo as one program, where a script file with `declare module '<workspace package>'` (a lint test fixture in TanStack Query) replaces the real package for every importer. Such files are left out; augmentations (`declare module` inside a module file) stay in.

   **Oracle tiers.** `ORACLE_TIER=strict` (default, the headline) is the above. `ORACLE_TIER=preconstruct-dev` also writes the `dist/` redirect files that `preconstruct dev` writes in a checkout, from the repo's own `preconstruct` config (`export * from '../src/<entrypoint>'`); it applies only to repos that use preconstruct (xstate). It is a sensitivity check, reported next to the strict tier, never instead of it.

   **Coverage and bounds.** Every result now records `claims` (TP + FP + unjudged), `coverage` (judged / claims), and `sensitivity`: precision and recall if every unjudged claim were wrong, and if every one were right. Unjudged claims are never dropped from the report.

   The earlier held-out set is re-scored with these fixes against the same frozen build.

9. **A second DiffWatch set is scored next to Q1's: tests whose use DiffWatch confirmed (2026-12-09).** Q1 counts a test only if it imports the export by name (step 4, decision #6). Once the oracle could resolve `import … from 'zod'` inside zod (change 8), 84 zod tests showed up as misses. DiffWatch lists every one of them, as a test that reaches the export through a namespace (`z.string()`), and marks each use **confirmed** (decision #65). The variant `withConfirmedTests` adds every listed test that takes the module itself (distance 1, no other file in between) and whose use is confirmed to DiffWatch's set and scores it the same way, so false positives those tests bring are counted too. **Q1 as defined stays the headline.** The variant shows how much of the gap is definition, not tracing. Tushar approved making the report itself count them (decision #69, 2026-12-09), after which Q1's own numbers include them and the variant matches Q1 for those tests.

10. **Registered with `heldout3`, before any run on it (2026-12-09); none changes how TP, FP or FN are counted.**
    - `bench/summarize.mjs` reports **F1** (2TP / (2TP + FP + FN)) with its bootstrap interval.
    - `bench/consumers.mjs` records each selected commit's **analysis wall time** (`analyzeSeconds`) and whether the report was **incomplete**.
    - `bench/eligible.mjs` and `bench/sets.mjs` take the set name, so `heldout3` uses the same code as `heldout2`.
