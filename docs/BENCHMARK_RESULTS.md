# Benchmark results

These are measured results for the questions in [BENCHMARK_METHODOLOGY.md](BENCHMARK_METHODOLOGY.md). That file was committed before any result here (`b527427`), and the scripts were frozen before the held-out run (`a1da832`). Every change made after that is listed in its "Changes" section. Raw outputs are in `bench/results/`. Earlier measurements (32 labeled PRs, the 26-library packaging corpus, run time and memory) are in [benchmark.md](benchmark.md).

Run on 2026-12-08, re-scored on 2026-12-09: macOS, Node 24.11.1, TypeScript 6.0.2, madge 8.0.0, dependency-cruiser 18.9.0. Same input, same output: every tool here is deterministic.

## Final fresh held-out set (`heldout3`): **holds up on precision and recall, but covers only 38% of claims**

- **Registration:** registered before any run (`9040902`), with eligibility committed before any run (`7ca06c0`).
- **Build:** scored on 2026-12-09 with the frozen build of `9040902`, so decisions #70–#73 are included. Nothing was changed because of this result.
- **Repos:** six DiffWatch had never been run on: io-ts, slate, TanStack/router, TanStack/table, graphql-js, pinia. react-router was not eligible: it has no root tsconfig.
- **Size:** 60 commits, 504 findings.
- **Oracle:** strict.
- **Status:** this is the last held-out round of Phase 3.

| | Precision | Recall | F1 | Coverage |
|---|---|---|---|---:|
| **Micro** (pooled) | **0.978** [0.958, 0.989] | **0.982** [0.964, 0.997] | 0.980 [0.966, 0.988] | **37.6%** |
| Macro (mean of repos) | 0.972 [0.920, 0.985] | 0.985 [0.959, 0.997] | | |
| If every unjudged claim were wrong / right | 0.368 / 0.992 | | | |

**Verdict, by the registered rule** (precision and recall at least 0.90, lower bounds at least 0.85): **holds up.** That is the rule's answer, and it has to be read with the coverage next to it:

- **Only 37.6% of DiffWatch's claims could be judged.** The other 2,708 claims are all one kind: a file in one workspace package imports another workspace package by its package name, for example `import { Link } from '@tanstack/react-router'` in an example app. DiffWatch follows these imports through `package.json` (decision #61). The oracle can't: it needs installed `node_modules`, and the benchmark never installs anything.
- **slate, TanStack/router and TanStack/table are flagged** (coverage 33%, 19% and 29%, below the registered 70%).
- **So this result says:** inside a package, DiffWatch's claims match the type checker 98% of the time. It says nothing measured about cross-package claims. If all of those were wrong, precision would be 0.37.

| Repo | Findings | TP | FP | FN | Unjudged | Precision | Recall | F1 | Coverage | Analysis time, median / slowest |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| gcanti/io-ts | 221 | 593 | 0 | 16 | 0 | 1.000 | 0.974 | 0.987 | 100% | 1.4 / 2.4 s |
| ianstormtaylor/slate | 13 | 188 | 3 | 10 | 389 | 0.984 | 0.949 | 0.967 | 33% ⚑ | 2.3 / 2.3 s, all 10 incomplete* |
| TanStack/router | 102 | 283 | 26 | 3 | 1,351 | 0.916 | 0.990 | 0.951 | 19% ⚑ | 13.8 / 16.5 s |
| TanStack/table | 135 | 397 | 1 | 0 | 968 | 0.997 | 1.000 | 0.999 | 29% ⚑ | 6.5 / 19.0 s |
| graphql/graphql-js | 18 | 51 | 0 | 0 | 0 | 1.000 | 1.000 | 1.000 | 100% | 2.1 / 2.3 s |
| vuejs/pinia | 15 | 86 | 6 | 0 | 0 | 0.935 | 1.000 | 0.966 | 100% | 1.4 / 1.7 s |
| **All** | 504 | 1,598 | 36 | 29 | 2,708 | 0.978 | 0.982 | 0.980 | 37.6% | |

\* slate commits slate's own copy of yarn (`.yarn/releases/yarn-4.18.0.cjs`, 3.8 MB), which is over the 2 MB file-size limit. DiffWatch skips it and marks every report incomplete, as designed. The file isn't imported by any code, so no finding changes. Raising the limit was not done: the frozen evaluation stays as run.

- **Confirmed-only precision:** 0.998. Of the claims DiffWatch marks confirmed, 1,598 were right, 3 were counted wrong, and 2,657 were unjudged.
- **False positives by DiffWatch's own label:**
  - confirmed: 3;
  - `re-exports`: 17 (exposure, per decision #72);
  - `whole-module`: 16.
- **File-level tools on the same commits:** madge and dependency-cruiser both reach precision 0.138 and recall 0.652. They find the same files.

### Hand checks, by the registered severity rule

Every confirmed FP and every FN was checked (each repo has under 50).

| Severity | Count | What it is |
|---|---:|---|
| **High: real miss** | 26 | io-ts (16): `export { nullType as null, voidType as void }` gives a value a second name, and users write `t.null`. DiffWatch's namespace-member check looks only for `nullType`. slate (10): tests import `slate/src/utils/deep-equal`, a subpath into a workspace package that has no `exports` field. Package-subpath resolution only handles packages with `exports`. |
| **High: wrong confirmed claim** | 0 | |
| Medium: wrong unconfirmed claim | 16 | `whole-module` FPs, disclosed as such in the report; not hand-checked (the rule checks confirmed claims and misses) |
| Low: `re-exports` counted as FP | 17 | by decision #72 |
| **Oracle error** (still counted above) | 6 | router (3): the oracle counts a use of `BaseTanStackRouterDevtoolsPanel` also as a use of `default` (`export default BaseTanStackRouterDevtoolsPanel`). DiffWatch reports that same file under the named export's finding. slate (3): `const { Editable } = require('../src')` and then `<Editable />` in a test is a real use, which the oracle can't follow. |

The two High causes are new blind spots, listed under "What to improve" (items 7 and 8). Per the registration they are not fixed before this result is published. A fix will be measured on development data and labelled that way.

## Fresh held-out set (`heldout2`): **does not hold up**

Registered before any run (`04cdb03`), eligibility committed before any run (`28e2668`), scored on 2026-12-09 with the frozen build of `04cdb03`. Six repos DiffWatch had never been run on: ajv, apollo-client, arktype, fp-ts, mobx, valtio. 60 commits, 1,308 findings. Strict oracle; the `preconstruct-dev` tier gives identical numbers (none of the six uses preconstruct).

| | Precision | Recall | Coverage |
|---|---|---|---:|
| **Micro** (pooled) | **0.675** [0.611, 0.770] | **0.952** [0.845, 0.986] | 96.8% |
| Macro (mean of repos) | 0.848 [0.798, 0.884] | 0.884 [0.858, 0.966] | |
| If every unjudged claim were wrong / right | 0.653 / 0.685 | | |

**Verdict, by the registered rule** (precision and recall at least 0.90, lower bounds at least 0.85): **not holding up.** Precision fails clearly; recall passes its point value but its lower bound (0.845) misses 0.85.

| Repo | Findings | TP | FP | FN | Unjudged | Precision | Recall | Confirmed-only P | madge P / R |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| ajv-validator/ajv | 22 | 34 | 4 | 0 | 0 | 0.895 | 1.000 | 0.895 | 0.354 / 0.676 |
| apollographql/apollo-client | 18 | 47 | 14 | 0 | 0 | 0.770 | 1.000 | 0.825 | 0.337 / 0.638 |
| arktypeio/arktype | 923 | 2,996 | 1,628 | 23 | 0 | 0.648 | 0.992 | 0.811 | 0.157 / 0.412 |
| gcanti/fp-ts | 192 | 87 | 0 | 132 | 0 | 1.000 | **0.397** | 1.000 | 0.057 / 1.000 |
| mobxjs/mobx | 133 | 304 | 88 | 28 | 178 | 0.776 | 0.916 | 0.874 | 0.109 / 0.075 |
| pmndrs/valtio | 20 | 127 | 0 | 0 | 0 | 1.000 | 1.000 | 1.000 | 0.221 / 0.150 |
| **All** | 1,308 | 3,595 | 1,734 | 183 | 178 | 0.675 | 0.952 | 0.826 | 0.127 / 0.413 |

mobx is flagged under the registered rule: its coverage is 68.8%, below 70%.

**Where the errors come from** (cause labels; diagnostic, they don't change the numbers):
- **arktype is 94% of all FPs.** 931 are claims DiffWatch itself marks as not confirmed (770 `whole-module`, 161 `unresolved`): arktype passes namespaces around a lot. 677 are re-exports in files that also have code, which DiffWatch counts as a use and the oracle doesn't.
- **20 arktype FPs are oracle errors, checked by hand.** `ArkEnv` is an interface merged with a namespace. `findReferences` doesn't follow imports of it, but the type checker resolves `node.ts`'s import straight to the export, and `node.ts` uses `ArkEnv.meta`. DiffWatch was right; they are left as FPs because the oracle wasn't changed after seeing these results.
- **fp-ts recall of 0.397 is mostly the test definition again.** 126 of its 132 misses are tests DiffWatch lists, reached as `RM.<name>` with the use confirmed, and Q1 counts only tests that import by name. With the confirmed-tests variant (change 9), fp-ts recall is 0.973.
- **Real DiffWatch misses found (7):**
  - fp-ts, 6: `src/Map.ts` reads `export const elem: … = RM.elem` from `import * as RM from './ReadonlyMap'`, and is not listed for `elem`, `member` and `isSubmap` (nor `Set.ts` for three ReadonlySet names). `RM.lookup`, written the same way, *is* listed, so the cause is not yet known.
  - mobx, 1: `import babelPlugin = require("./babel")`, then `babelPlugin.TransformResult` in a type. DiffWatch doesn't follow `import x = require()` as a namespace.
- **file-level tools:** madge and dependency-cruiser stay far below (0.127 / 0.413 pooled), as on the other sets.

**What this changes:** the earlier held-out precision (0.979–0.994) came from three repos whose code mostly imports names directly. On namespace-heavy code (arktype, like zod on the dev set), DiffWatch's whole-module over-approximation and its re-export rule cost a lot of precision. Its own "not confirmed" label catches most of it: confirmed-only precision is 0.826. **Any fix made now is measured on the dev set, and needs a new held-out set to claim a gain.** These numbers stay as they are.

## After decisions #69–#73: `heldout2` and dev re-scored (development data, not new evidence)

**Read this as a progress report.** `heldout2` found the problems these decisions fix, so re-scoring it with the fixed build is a development result. The frozen-build numbers above stay the published `heldout2` result. Same oracle (strict tier), same scripts, **same commits** (selection was identical in every repo, checked), current build (`ccec50c`; the code is that of `f120709` plus decision #73, which only adds blind-spot entries). Raw: `bench/results/consumers-heldout2-after72.json`, `consumers-dev-after72.json` and their summaries.

| Set | Build | Precision | Recall | F1 | Confirmed-only P | Coverage | Unjudged |
|---|---|---|---|---|---:|---:|---:|
| heldout2 | frozen `04cdb03` (published) | 0.675 [0.611, 0.770] | 0.952 [0.845, 0.986] | 0.790 [0.727, 0.840] | 0.826 | 96.8% | 178 |
| heldout2 | current, **dev data** | 0.674 [0.611, 0.757] | **0.999** [0.996, 1.000] | 0.805 [0.758, 0.862] | **0.972** | 96.4% | 210 |
| dev (ky, zod, hono) | `e96ab9f` | 0.827 [0.767, 0.863] | 0.995 [0.986, 1.000] | | 0.955 | 92.5% | 40 |
| dev (ky, zod, hono) | current | 0.827 [0.767, 0.863] | 0.995 [0.986, 1.000] | 0.903 [0.866, 0.925] | **0.990** | 92.5% | 40 |

**What changed, and why:**
- **Every named miss is fixed.** fp-ts: `Map.ts` is now listed for `elem`, `member`, `isSubmap`, and `Set.ts` for `getEq`, `isSubset`, `some` (decision #70). mobx: `vite.ts` is listed for `TransformResult` through `import babelPlugin = require("./babel")` (#71). fp-ts recall 0.397 -> 1.000 (most of it is #69, tests reached through `RM.<name>`), mobx 0.916 -> 1.000, arktype 0.992 -> 0.999.
- **Precision did not move,** because #72 doesn't remove claims; it labels them. The 791 re-export claims the oracle counts as FPs are now `re-exports` (exposure), not `confirmed`. That is why confirmed-only precision rose from 0.826 to 0.972.
- **mobx precision fell, 0.776 -> 0.648,** from 96 new FPs:
  - 90 are JS tests (`__tests__/base/*.js`) that `require("../../src/mobx.ts")` and call or destructure the export: `mobx.getDependencyTree(…)`, `const { makeObservable } = mobx`, `m.isBoxedObservable` (re-exported from `isObservableValue`). **All 90 were checked**, mechanically and then the leftovers by hand: each one uses the export. `findReferences` doesn't follow `require()` in a `.js` file, so these are **oracle errors**. They became claims because decision #69 counts confirmed namespace tests as naming the export. They stay counted as FPs here.
  - 6 are labelled `whole-module` or `re-exports` in the report (`jest.setup.ts` passes the namespace whole; `mobx.ts` re-exports).
- **What's left:** 3 arktype misses, all files that write `declare global { interface ArkEnv { … } }`. That is declaration merging into a global interface, a documented blind spot (decision #32).

**Not fixed, documented instead** (decision #73 reports them as blind spots):
- CommonJS exports (`module.exports`, `exports.x`): never compared as contracts.
- `export =` of a value or a class: never compared as a contract. Only members of a merged namespace are.
- `declare global` / `declare module` augmentations: their users are not traced.
- Namespaces that escape (`use(ns)`, `{ ...ns }`) stay `whole-module`. They are still the largest FP source (769 on heldout2, 66 on zod), and the report labels them "may use it".

## Q1. Consumer tracing against the `findReferences` oracle

**Updated 2026-12-09.** The oracle was fixed and extended (methodology changes 6 and 8), and every result below was re-scored with it. The numbers first published on 2026-12-08 are kept at the end of this section. **The first held-out set is no longer held out:** decision #64 and the oracle fixes were found on it. The fresh set `heldout2` (registered in the methodology before any run) is what can show how DiffWatch does on unseen code.

Each cell is precision / recall on the claims the oracle can judge, micro-averaged; brackets are 95% bootstrap intervals (commits resampled within each repo). **Coverage** is the share of DiffWatch's claims the oracle could judge; the rest are not dropped, see the bounds.

### First held-out set (trpc, TanStack Query, xstate), 30 commits, 232 findings

| DiffWatch build | Oracle tier | Precision | Recall | Coverage | Precision if unjudged all wrong / all right |
|---|---|---|---|---:|---|
| frozen `a1da832` | strict | **0.979** [0.958, 0.990] | **0.984** [0.968, 0.992] | 79.6% | 0.779 / 0.983 |
| frozen `a1da832` | preconstruct-dev | 0.934 [0.890, 0.984] | 0.986 [0.970, 0.992] | 99.9% | 0.933 / 0.934 |
| current (`c7c0ac0`, not held out) | strict | 0.987 [0.973, 0.995] | 0.990 [0.973, 0.997] | 79.6% | 0.785 / 0.990 |
| current (`c7c0ac0`, not held out) | preconstruct-dev | 0.940 [0.895, 0.990] | 0.990 [0.975, 0.997] | 99.9% | 0.940 / 0.940 |

Macro averages (mean of the three repos), frozen build, strict: precision 0.962 [0.925, 0.976], recall 0.982 [0.960, 0.991].

**Per repository, frozen build:**

| Repo | Strict: P / R, coverage | preconstruct-dev: P / R, coverage |
|---|---|---|
| trpc/trpc | 0.989 / 0.978, 100% | same (no preconstruct) |
| TanStack/query | 0.900 / 0.977, 100% | same (no preconstruct) |
| statelyai/xstate | 0.999 / 0.991, **64.4%** | 0.913 / 0.992, 99.9% |

### Development set (ky, zod, hono), 30 commits, 112 findings, current build (`e96ab9f`)

| Repo | Precision | Recall | Coverage | Confirmed-only precision |
|---|---:|---:|---:|---:|
| sindresorhus/ky | 0.912 | 1.000 | 83.0% | 0.934 |
| colinhacks/zod | 0.723 | 1.000 | 100% | 0.989 |
| honojs/hono | 0.962 | 0.974 | 94.0% | 0.962 |
| **All (micro)** | **0.827** [0.767, 0.863] | **0.995** [0.986, 1.000] | 92.5% | 0.955 |

**Decision #69 (approved by Tushar on 2026-12-09), before and after, dev set:** a test that uses the export through a namespace with the use confirmed now names it. Zod's recall went from 0.520 to 1.000 (84 tests), at precision 0.576 -> 0.723; overall 0.800 / 0.790 -> 0.827 / 0.995. The 4 new FPs, all on ky, are tests doing `const {default: ky} = await import('../source/index.js')`: they do use the default export, and the oracle's `findReferences` doesn't follow the destructured `import()`. Measured on the dev set only; the fresh held-out numbers above are from the build before this change and stay as they are.

**Namespace analysis, before and after (decisions #65, #66), same oracle:** the build just before it (`3a26602`) against the current one, both scored with the strict oracle on the dev set.

| Repo | Before: P / R, FP | After: P / R, FP |
|---|---|---|
| colinhacks/zod | 0.045 / 0.507, 1,481 FP (1,393 `whole-module`) | 0.576 / 0.520, 67 FP (66 `whole-module`) |
| sindresorhus/ky | 0.934 / 1.000 | unchanged |
| honojs/hono | 0.962 / 0.974 | unchanged |
| **All (micro)** | 0.168 [0.097, 0.255] / 0.812 | **0.800** [0.703, 0.852] / 0.790 |

Zod's TPs rose from 70 to 91: findings that cascade suppression (decision #41) used to hide are now reported. The before build has 108 findings, the after build 112. Measured on the dev set, where the change was developed, so this is not a held-out gain.

### Reading these numbers honestly

- **The oracle's reach changed the picture more than DiffWatch did.** Fixing the oracle (directory imports, workspace packages, a shadowing test fixture) turned 234 unjudged held-out claims into judged ones. TanStack Query's precision went from 1.000 on 80 judged claims to 0.900 on 239: the claims that used to be invisible were less precise than the visible ones. **A precision measured on two thirds of the claims was not a good estimate of the whole.**
- **xstate is still only 64% covered by the strict oracle.** Its packages publish only build output (`dist/`), which isn't in git, so plain TypeScript can't follow `import … from 'xstate'`. The `preconstruct-dev` tier writes the redirect files xstate's own build tool writes, and then covers 99.9%. Its 285 newly judged TPs and 91 FPs are all on that one repo. Both tiers are shown; neither replaces the other.
- **What the false positives are.** On every set, nearly all FPs are of two kinds: (1) `whole-module` claims, where a file takes the module as a namespace and DiffWatch can't show it uses this export (it says so in the report: "may use it: takes the whole module"); (2) re-exports in files that also have code, which DiffWatch counts as a use and the oracle doesn't (a definition difference). **Confirmed-only precision**, which drops the claims DiffWatch itself marks as not confirmed, is 0.956 on the dev set and 0.987 on the current-build held-out set.
- **Zod's recall was 0.520 because of a definition, not a tracing gap.** All 84 misses were tests DiffWatch listed, reached as `z.<name>` with the use confirmed, while Q1 counts a test only if it names the export. Decision #69 now makes such tests name it; zod's recall is 1.000.
- **One real miss in the preconstruct tier:** an xstate type-check fixture imports `../../packages/core/dist/xstate.cjs.mjs` by relative path. DiffWatch doesn't follow paths into build output, by design; only the tier that writes that file can see the import.

### First published numbers (2026-12-08, old oracle), kept for the record

| Set | Commits | Findings | TP | FP | FN | Precision | Recall | Not judgeable |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Held-out, frozen build | 30 | 232 | 1,230 | 7 | 18 | 0.994 | 0.986 | 611 |
| Development, build before #65/#66 | 30 | 108 | 258 | 483 | 7 | 0.348 | 0.974 | 1,096 |

Two oracle bugs inflated or hid parts of these: the merged-declaration bug (change 6) and the resolution gaps (change 8). Re-scoring the same frozen build with only change 6 gave identical held-out numbers.

## Q2. File-level tools on the same question

For each finding, madge and dependency-cruiser answer "who imports the origin file?". The answers are scored against the same oracle set. For DiffWatch, claims the oracle can't judge are left out, as in Q1. **Re-scored 2026-12-09 with the strict oracle** (methodology change 8); the held-out rows use the frozen DiffWatch build, the dev rows the current one.

| Set | Tool | TP | FP | FN | Precision | Recall |
|---|---|---:|---:|---:|---:|---:|
| **Held-out** | **DiffWatch** (frozen `a1da832`) | 1,440 | 31 | 23 | **0.979** | **0.984** |
| Held-out | madge 8.0.0 | 490 | 5,773 | 973 | 0.078 | 0.335 |
| Held-out | dependency-cruiser 18.9.0 | 504 | 5,801 | 959 | 0.080 | 0.344 |
| Development | DiffWatch (current) | 323 | 81 | 86 | 0.800 | 0.790 |
| Development | madge 8.0.0 | 221 | 394 | 188 | 0.359 | 0.540 |
| Development | dependency-cruiser 18.9.0 | 221 | 398 | 188 | 0.357 | 0.540 |

DiffWatch leaves out 377 held-out claims and 40 dev claims the oracle can't judge; the file-level tools' answers are all scored.

**Why the file-level tools fall short:**
- **Low recall:** they list only the files that import the origin file *directly*. Barrels sit between most exports and their users, so the real consumers import the barrel, not the origin file.
- **Low precision:** every importer of the file is listed, whether or not it uses the changed export.
- **Not judged:** whether they could do better with transitive closure. That would raise their recall but lower their precision further. Only their direct answer was measured.

**Zod (dev), per repo:** DiffWatch 0.576 / 0.520, madge 0.229 / 0.229. On 2026-12-08, before the namespace analysis and with the old oracle, DiffWatch was no more precise than madge on zod; it now is, by a wide margin.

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

### Final run (2026-12-09, code at `69bf937`)

- **Scope:** `src/contracts/**` and `src/graph/**`, now including `namespaceUsage.ts`. Config: `bench/stryker.final.config.json`, the same settings as before.
- **Result:** 1,796 mutants in 124 minutes. Raw output, every mutant with its status: `bench/results/mutation/mutation-final.json` (the console log is git-ignored, like the first run's).

| File | Mutants | Killed | Timed out | Survived | No coverage | Stryker score | **Strict (killed only)** |
|---|---:|---:|---:|---:|---:|---:|---:|
| **All files** | **1,796** | **1,399** | **39** | **264** | **94** | 80.1% | **77.9%** |
| contracts/compare.ts | 435 | 358 | 7 | 65 | 5 | 83.9% | 82.3% |
| contracts/polarity.ts | 172 | 153 | 12 | 5 | 2 | 95.9% | 89.0% |
| contracts/signature.ts | 169 | 128 | 1 | 32 | 8 | 76.3% | 75.7% |
| contracts/variance.ts | 184 | 141 | 0 | 27 | 16 | 76.6% | 76.6% |
| graph/buildGraph.ts | 315 | 243 | 14 | 50 | 8 | 81.6% | 77.1% |
| graph/consumers.ts | 190 | 133 | 3 | 40 | 14 | 71.6% | 70.0% |
| graph/namespaceUsage.ts | 285 | 201 | 2 | 42 | 40 | 71.2% | 70.5% |
| graph/paths.ts | 36 | 34 | 0 | 2 | 0 | 94.4% | 94.4% |
| graph/resolve.ts | 10 | 8 | 0 | 1 | 1 | 80.0% | 80.0% |

**Invalid mutants** (compile or runtime errors): 0. **Equivalent mutants:** not classified by Stryker. Two are known by hand (`paths.ts`, above); the rest are not checked, so the strict score is a lower bound on test strength only in that sense.

**How to read it:**
- **Use the strict score (77.9%).** Stryker counts a timeout as killed. This run shared the machine with other test runs for part of its 124 minutes, and timeouts rose from 13 at the 1,271-mutant mark to 39 at the end. Some of those 39 are load, not tests catching an endless loop.
- **Not comparable one to one with the first run** (75.6% / 74.7% on 1,333 mutants): the scope grew by `namespaceUsage.ts`, and the code changed.
- **The code measured is `69bf937`.** Later commits changed detail strings in `consumers.ts` and `namespaceUsage.ts` (security review L1) and nothing else in scope.

**Where the assertion gaps are:**
- **Survivors by kind:** 129 `ConditionalExpression` (a condition forced true or false), 42 `StringLiteral` (mostly `detail` wording no test asserts), 24 `LogicalOperator`, 18 `MethodExpression`, 15 `EqualityOperator`.
- **Untested code (no coverage):** `namespaceUsage.ts` 40 (alias chains and destructuring forms that no fixture uses), `variance.ts` 16, `consumers.ts` 14.
- **Weakest files, strict:** `consumers.ts` 70.0% and `namespaceUsage.ts` 70.5%. They decide the usage labels; a wrong label there would not change which files are listed, only how each is described.
- **Not done:** a test per survivor. That is open work, deliberately not started as another optimization cycle.

## Q3b. Contract severity on injected edits (`heldout3` repos)

- **Registration:** registered before any run (`fbb4a29`) and run with the build of `cf917ef`.
- **Sample:** 6 repos × 10 real exported functions × 5 edits = **300 cases**. Each edit defines its own right answer.

| Edit | Right answer | Correct | DiffWatch's rule |
|---|---|---:|---|
| append a required parameter | breaking | **60 / 60** | `param-added-required` |
| append an optional parameter | non-breaking | **60 / 60** | `param-added-optional` |
| remove the `export` keyword | breaking | **60 / 60** | `export-removed` |
| rename the function | breaking | **60 / 60** | `export-renamed` |
| add a statement to the body | not breaking | **60 / 60** | `body-only` |

**300 of 300 correct, in every repo.**

**What this does and does not show:**
- **Simple edits only.** These are the simplest contract edits, on plain exported functions. A perfect score shows that the severity rules and the export bookkeeping (removed, renamed) work on real code in six unseen repos. It says nothing about changes to types, interfaces, classes, overloads or generics, which are harder. Those are covered only by Q3's 32 labeled PRs (one labeler; a second is on the human checklist).
- **Sample makeup:** the registered sample takes any non-test file, so most of the router and table functions are in `benchmarks/`, `examples/` and `e2e/` folders, not the libraries' public code.
- **Incomplete reports:** all 50 slate cases ran with an incomplete report, because of slate's vendored yarn file (see `heldout3`). The changed function was analysed in every case.

Raw output: `bench/results/contracts-heldout3.json` (every case, with the severity and rules DiffWatch gave).

## Q6. Review-risk heuristic on repository history

- **Registration:** registered before any run (`4d8cbb1`), with the heuristic frozen at that commit (decision #76).
- **Data:** zod and hono, the last 200 first-parent commits before 2026-06-01 each. 277 changed source files and were scored. No errors.
- **Label:** a fix-like commit touched the same files within 60 days. Base rate 42.2%.

| Score | AUC against the label | 95% interval |
|---|---:|---|
| **Risk points** | **0.783** | [0.730, 0.832] |
| Points without the history signals (fix-history, churn) | 0.711 | [0.650, 0.766] |
| Source lines changed alone (size-only baseline) | 0.614 | [0.548, 0.680] |
| **Points AUC − lines AUC** | **+0.169** | [0.092, 0.249] |

**Verdict, by the registered rules:**
- **ranks better than chance:** yes, the lower bound is 0.730 > 0.5;
- **adds something over size alone:** yes, the lower bound of the difference is 0.092 > 0.

| Level | Changes | Fixed later | Rate |
|---|---:|---:|---:|
| low | 33 | 3 | 9.1% |
| medium | 229 | 101 | 44.1% |
| high | 11 | 9 | 81.8% |
| unknown (analysis incomplete) | 4 | 4 | 100% |

**How to read this, and what it does not show:**
- **The label is a proxy.** "A file was fixed later" is not "this change caused a bug". Files that are fixed often score high on fix-history and are fixed again; that is the leak stated at registration. Without the history signals the AUC drops to 0.711, which is still above chance.
- **The levels are coarse.** 83% of changes are `medium`, and in hono every change is `medium` or `high` (no `low`). The points rank changes much better than the three bands separate them.
- **The repositories differ** (exploratory, not registered): AUC 0.867 in zod and 0.686 in hono. Two repositories are not enough to say how it generalizes.
- **The points were set by hand,** and nothing was changed after this result. By the registration, a changed heuristic is a new version, to be measured on other repositories.

Raw output: `bench/results/risk-q6.json` (every change, its level, points and label).

## Resource use: heap limit against process memory (A13 review, 2026-12-09)

`--max-memory` sets the analysis worker's V8 heap limit (`maxOldGenerationSizeMb`, decision #61). Peak process memory (RSS) was measured with `/usr/bin/time -l` on benchmark commits (macOS, Node 24.11.1, built CLI). Times were taken while a benchmark ran in the background, so they are upper bounds.

| Repo, commit | Heap limit | Outcome | Peak RSS | Time |
|---|---:|---|---:|---:|
| TanStack/query `a1e24973` | 4,096 MB (default) | complete | 1,162 MB | 5.7 s |
| TanStack/query `a1e24973` | 800 MB | complete | 1,073 MB | |
| TanStack/query `a1e24973` | 400 MB | stopped, exit 3 | 664 MB | |
| TanStack/query `a1e24973` | 200 MB | stopped, exit 3 | 502 MB | |
| statelyai/xstate `36ae907b` | 4,096 MB (default) | complete | 1,315 MB | 9.1 s |
| statelyai/xstate `36ae907b` | 300 MB | stopped, exit 3 | 575 MB | 2.0 s |
| trpc/trpc `d45d5527` | 4,096 MB (default) | complete | 990 MB | 3.9 s |
| trpc/trpc `d45d5527` | 300 MB | stopped, exit 3 | 585 MB | 2.1 s |

**What this shows:**
- **The limit works as a heap limit:** a run that needs more is stopped and reports itself incomplete (exit 3), as `test/limits.test.ts` checks.
- **It is not a process limit.** Peak RSS was 270 to 300 MB above the heap limit whenever the limit was hit. That is the main thread, the worker's own baseline (a second V8 isolate with its code), and memory outside the V8 heap (buffers for `git` output). The CLI help and the README now say so.
- **For the hosted App (Phase 2b),** a worker thread is not enough isolation: it shares the process with the server, and its memory outside the heap is not limited. Each analysis will run in its own child process, killed by the parent on timeout, under an operating-system memory limit (a container's cgroup) set about 400 MB above the heap limit. A crash or an out-of-memory kill then ends one job, not the server.

**Not measured:** a GitHub-hosted runner (7 GB), Linux RSS (it may differ from macOS), and repos larger than xstate.

## Not measured

- **`vitest related`:** not run, because it loads the target repo's config (methodology).
- **Whether a listed test would actually fail:** that needs running the repo's tests.
- **BugsJS:** excluded (methodology).

## What to improve (found by this benchmark)

1. **Namespace precision:** done (decisions #65, #66); zod's FPs went from 1,481 to 67 with the same oracle. Measured on dev only.
2. **`import()` types:** done (decision #64).
3. **Tests that use the export through a namespace** (`z.name`, confirmed) now rank as naming it: done (decision #69, approved by Tushar). Dev recall 0.790 -> 0.995. Not yet measured on unseen code.
6. **Real misses from the fresh held-out set:** done. The fp-ts cause was an alias of a member never used later in its file (decision #70); mobx was `import x = require()` (#71). Measured on development data above.
4. **Re-exports in files that also have code:** done (decision #72). They are now `re-exports`, exposure rather than use; the edge is still followed. The oracle still counts them as FPs, so precision is unchanged and confirmed-only precision rises.
5. **`whole-module` claims** remain the main FP source wherever the namespace escapes (91 in xstate under the preconstruct tier, 66 in zod). They are labelled "may use it" in the report.

7. **Alias exports through a namespace** (found on `heldout3`): `export { nullType as null }` gives a value a second name. Usage checks should accept every exported name of the changed value, not only the declared one. Open.
8. **Subpaths into a workspace package without an `exports` field** (`slate/src/utils/deep-equal`, found on `heldout3`): resolve them by the package folder, as Node does. Open.
9. **Cross-package claims are unmeasured** (62% of `heldout3` claims): measuring them needs an oracle that resolves workspace packages without installing anything. Open, and a limit on what the held-out numbers say.

There is no further held-out round in Phase 3 (registration of `heldout3`). Fixes for 7 and 8, if made, are measured on development data and labelled that way. The held-out numbers above stay as they are.
