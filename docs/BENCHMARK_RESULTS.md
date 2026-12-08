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

## Not measured

- **`vitest related`:** not run, because it loads the target repo's config (methodology).
- **Whether a listed test would actually fail:** that needs running the repo's tests.
- **BugsJS:** excluded (methodology).

## What to improve (found by this benchmark)

1. **Namespace precision:** for `import * as z`, check whether the file accesses `z.<name>` or `z.<ns>.<name>`. Keep the file as a consumer when the namespace object escapes (passed, spread, indexed with a non-literal). Expected effect: most of Zod's 469 FPs.
2. **`import()` types:** read `ImportTypeNode` (`import('./x').Name`) as an edge that names `Name`. This is xstate's only true miss.
3. **Whole-module tests:** a test that destructures a dynamic import (`const { jsx } = await import('./index')`) names the export. It could count as importing it by name.

Any of these, once made, is measured on a **new** held-out set. These held-out numbers stay as they are.
