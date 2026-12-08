# Benchmark results

These are measured results for the questions in [BENCHMARK_METHODOLOGY.md](BENCHMARK_METHODOLOGY.md). That file was committed before any result here (`b527427`), and the scripts were frozen before the held-out run (`a1da832`). Every change made after that is listed in its "Changes" section. Raw outputs are in `bench/results/`. Earlier measurements (32 labeled PRs, the 26-library packaging corpus, run time and memory) are in [benchmark.md](benchmark.md).

Run on 2026-12-08: macOS, Node 24.11.1, TypeScript 6.0.2, madge 8.0.0, dependency-cruiser 18.9.0. Same input, same output: every tool here is deterministic.

## Q1. Consumer tracing against the `findReferences` oracle

| Set | Repos | Commits | Findings scored | TP | FP | FN | Precision | Recall | Not judgeable |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Held-out** | trpc, TanStack/query, xstate | 30 | 232 | 1,230 | 7 | 18 | **0.994** | **0.986** | 611 |
| Development | ky, zod, hono | 30 | 108 | 258 | 483 | 7 | 0.348 | 0.974 | 1,096 |

**Per repository:**

| Repo | Set | Precision | Recall | FP | FN |
|---|---|---:|---:|---:|---:|
| trpc/trpc | held-out | 0.988 | 0.977 | 6 | 12 |
| TanStack/query | held-out | 1.000 | 1.000 | 0 | 0 |
| statelyai/xstate | held-out | 0.999 | 0.991 | 1 | 6 |
| sindresorhus/ky | dev | 0.934 | 1.000 | 11 | 0 |
| colinhacks/zod | dev | 0.073 | 0.881 | 469 | 5 |
| honojs/hono | dev | 0.956 | 0.970 | 3 | 2 |

### Reading these numbers honestly

- **"Not judgeable" is large.** These are DiffWatch consumers reached through an import between workspace packages (`import … from '@tanstack/query-core'` inside the TanStack monorepo). DiffWatch follows them through the package's `package.json` (decision #39). The oracle uses TypeScript alone, with no `node_modules`, so it can't. They are counted as neither right nor wrong. **On the held-out set they are 611 of 1,848 DiffWatch claims (33%)**, and the precision above says nothing about them.
- **Zod's precision of 0.073 is real, and has one cause.** All 469 false positives are labeled `whole-module`. Zod's files take the module as a namespace (`export * as core from './core/index.js'`, then `import * as z from 'zod'`). DiffWatch lists every such file as a consumer, because a namespace *can* reach any name in it. Most never use the changed one. This is a deliberate over-approximation: a namespace object can be passed around and used anywhere, which a name check can't see. But it costs a lot of precision on namespace-heavy code. It is the main precision weakness this benchmark found. See "What to improve" below.
- **Re-exports in files that also have code:** `re-export-in-file-with-code`, 13 dev FPs and 7 held-out. Ky's `source/index.ts` re-exports types and also defines `ky`. DiffWatch counts the re-export as a use (src/graph/consumers.ts); the oracle doesn't count re-exports. This is a difference in definition, not a resolution error.
- **Misses (FN):**
  - **Tests counted only as whole-module** (`listed-as-whole-module-test`, 17 held-out and 7 dev). DiffWatch does list these tests, but as taking the whole module (`await import('../../index.js')`, then `z.compile(...)`). Q1 counts only tests that import the export by name, so they score as misses. They are still in the report, ranked lower.
  - **One true miss** in xstate (`not-listed`): a type-level `import('../src').AnyStateConfig` inside a type. DiffWatch's graph reads `import()` calls, but not `import()` *types*. It is a real gap, listed below.
- **One DiffWatch bug was found and fixed on the development set** (decision #63). A test that imports the export by name *and* loads the module with `import()` was ranked as namespace-only. Ky's dev recall went from 0.987 to 1.000. That fix was made before the held-out run.

## Q2. File-level tools on the same question

For each finding, madge and dependency-cruiser answer "who imports the origin file?". The answers are scored against the same oracle set. For DiffWatch, claims the oracle can't judge are left out, as in Q1.

| Set | Tool | TP | FP | FN | Precision | Recall |
|---|---|---:|---:|---:|---:|---:|
| **Held-out** | **DiffWatch** | 1,230 | 7 | 18 | **0.994** | **0.986** |
| Held-out | madge 8.0.0 | 484 | 5,779 | 764 | 0.077 | 0.388 |
| Held-out | dependency-cruiser 18.9.0 | 498 | 5,807 | 750 | 0.079 | 0.399 |
| Development | DiffWatch | 258 | 483 | 7 | 0.348 | 0.974 |
| Development | madge 8.0.0 | 211 | 373 | 54 | 0.361 | 0.796 |
| Development | dependency-cruiser 18.9.0 | 211 | 377 | 54 | 0.359 | 0.796 |

**Why the file-level tools fall short:**
- **Low recall:** they list only the files that import the origin file *directly*. Barrels sit between most exports and their users, so the real consumers import the barrel, not the origin file.
- **Low precision:** every importer of the file is listed, whether or not it uses the changed export.
- **Not judged:** whether they could do better with transitive closure. That would raise their recall but lower their precision further. Only their direct answer was measured.

**On Zod (dev), DiffWatch's precision is no better than madge's** (0.073 against 0.215, per repo). This is the namespace over-approximation again: there, DiffWatch is no more precise than a file-level tool.

## Q4. Test quality: mutation testing (StrykerJS 10.1.1)

StrykerJS changes one small thing in the code at a time (a condition, an operator, a string), then runs the tests. A mutant is "killed" when some test fails. Scope: `src/contracts/**` and `src/graph/**` (`bench/stryker.config.json`), vitest runner, per-test coverage. The full run took 34.6 minutes on 1,333 mutants.

**Stryker's score counts timeouts as killed.** A mutant that makes a loop never end is caught, but machine load can also turn a slow test into a timeout. So the strict score (killed only) is shown as well.

| File | Score | Strict (killed only) | Survived | No coverage |
|---|---:|---:|---:|---:|
| **All files** | **75.6%** | 74.7% | 234 | 91 |
| contracts/compare.ts | 83.7% | 82.3% | 66 | 5 |
| contracts/polarity.ts | 61.6% | 59.3% | 35 | 31 |
| contracts/signature.ts | 76.3% | 76.3% | 32 | 8 |
| contracts/variance.ts | 76.6% | 76.6% | 27 | 16 |
| graph/buildGraph.ts | 70.6% | 70.6% | 32 | 25 |
| graph/consumers.ts | 80.5% | 78.9% | 25 | 1 |
| graph/paths.ts | 44.4% | 44.4% | 16 | 4 |
| graph/resolve.ts | 80.0% | 80.0% | 1 | 1 |

**The two weakest files, with tests added, not scores adjusted:**
- **`paths.ts`** holds decision #20's path ranking, which makes reports deterministic. It had no unit test: the fixtures rarely have two competing paths. `test/paths.test.ts` now tests each rule. In each test, the alphabetical tie-break would pick the other path, so only the rule under test can decide. A first version of these tests did not do that, and the re-run showed it (two mutants still survived).
- **`polarity.ts`** holds decision #30's in/out direction of each type. Its class, arrow-function, callback, `extends`, alias-import and test-file rules were reached only through variance tests, or not at all. `test/polarity.test.ts` now has one small in-memory project per rule. One test pins a known limitation: functions inside an exported object literal are not walked.

**Re-run on just those two files, after the tests:**

| File | Before | After | Strict after | Left |
|---|---:|---:|---:|---|
| paths.ts | 44.4% | **94.4%** | 94.4% | 2 equivalent mutants: `byDistance <= 0` under a `!== 0` guard behaves the same |
| polarity.ts | 61.6% | **95.9%** | 80.8% | 5 survived, 2 no coverage. 26 timeouts, against 4 in an earlier re-run on the same code: partly load, so the strict score is the safer number |

**What survives in the other files:** mostly `ConditionalExpression` mutants (a condition forced to true or false), plus wording in `detail` strings. They are listed per line in `bench/results/mutation/mutation.json`; open it in the Stryker report viewer, or read it with `jq`. Writing a test per survivor is open work. Some are equivalent: for example, a cache-key string, or a `?.` on a value that is never undefined.

**Note:** the full run measured the code at `b527427`, before decisions #63 and #64 changed `consumers.ts` and `buildGraph.ts` slightly. The re-run measured the current code.

## Not measured

- **`vitest related`:** not run, because it loads the target repo's config (methodology).
- **Whether a listed test would actually fail:** that needs running the repo's tests.
- **BugsJS:** excluded (methodology).

## What to improve (found by this benchmark)

1. **Namespace precision:** for `import * as z`, check whether the file accesses `z.<name>` or `z.<ns>.<name>`. Keep the file as a consumer when the namespace object escapes (passed, spread, indexed with a non-literal). Expected effect: most of Zod's 469 FPs.
2. **`import()` types:** read `ImportTypeNode` (`import('./x').Name`) as an edge that names `Name`. This is xstate's only true miss.
3. **Whole-module tests:** a test that destructures a dynamic import (`const { jsx } = await import('./index')`) names the export. It could count as importing it by name.

Any of these, once made, is measured on a **new** held-out set. These held-out numbers stay as they are.
