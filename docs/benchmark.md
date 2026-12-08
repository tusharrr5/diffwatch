# Benchmark: DiffWatch on real merged PRs

First run of DiffWatch on a real repository, to see where Phase 1 holds up and where it doesn't.
Every verdict below was checked by hand against the PR's actual diff.

> **This is the development set.** These 8 ky PRs were used to find problems, and the fixes were checked against them. Results on them are a progress report, not an accuracy claim: an analyzer tuned on the PRs it is scored on will look better than it is. Accuracy is measured on the **held-out set** below (8 other ky PRs and 8 zod PRs), which no fix was made against.

- **Repo:** [sindresorhus/ky](https://github.com/sindresorhus/ky) (HTTP client, ~25 source files, plain TS, `source/index.ts` entry point, tests in `test/*.ts`)
- **ky at:** `3541888` (tag 2.2.0) · **DiffWatch at:** `ce8f947` (first run) → `5d96cd4` (after fixing problems 1–4 and 6) → `7ff3bb2` (after variance, problem 5), same 8 PRs
- **How:** each PR is a squash-merged commit, analyzed as `--base <sha>~1 --head <sha>`. Clone is `--no-checkout`; nothing in ky was installed or run.
- **Speed:** 0.7–0.9 s per PR at `ce8f947`; 0.5–1.1 s after the fixes.

## Headline: held-out, before fixes (frozen)

These are DiffWatch's numbers on 16 merged PRs it had never seen (8 ky, 8 zod), at `cba394c`, before any fix for what they exposed. **This table is frozen:** fixes J–O will not change it. After the fixes, a new held-out set from a third library gives the next honest number. Rerunning these 16 PRs after the fixes is a dev-set result, and is labelled that way.

| Held-out, before fixes (`cba394c`) | ky (8) | zod (8) | Total |
|---|---|---|---|
| Every real changed export found | 8/8 | 8/8 | 16/16 |
| Right rule for the main change | 8/8 | 8/8 | 16/16 |
| PRs with no false "breaking" | 7/8 | 8/8 | 15/16 |
| PR's own test listed at all | 7/7 | 2/8 | 9/15 |
| PR's own test in the top 5 shown | 2/7 | 2/8 | 4/15 |
| PRs with ≥ 5 noisy extra findings | 0/8 | 2/8 | 2/16 |
| Public/internal label right | 7/8 | 8/8 | 15/16 |

(The test rows count only PRs that change source code; ky #870 changed only a comment.)

## Dev set: results

Verdicts: ✅ right finding · ❌ missed (false negative) · ⚠️ wrong or noisy (false positive / wrong severity)

The last column is the rerun after the fixes. Problems 1–6 are rows A–F of the problems table below (1 = A … 6 = F).

| PR | Category | What really changed | Before: what DiffWatch reported (`ce8f947`) | Before: verdict | After fixes (`5d96cd4`) |
|---|---|---|---|---|---|
| [#606](https://github.com/sindresorhus/ky/pull/606) `1f2ad7f` | Public: renamed option | `prefixUrl` option renamed to `prefix`; new `baseUrl` option | **breaking** `KyOptions`: `prefixUrl` removed, `prefix`/`baseUrl` added (optional). **breaking** `NormalizedOptions`: `prefixUrl` removed, `prefix` added. Body-only on `Ky` and `kyOptionKeys`; `InternalOptions` type-changed | ✅ the break is found and correctly called breaking. ❌ the public `Options` interface (which `extends KyOptions` in the same file) is not flagged and `KyOptions` shows **0 consumers**, so users of `Options` are missing. ❌ no tests suggested | ✅ `Options` now reported: **breaking**, indirect via `KyOptions` (problem 2), with 5 consumers and 14 tests (`test/hooks.ts` at distance 1). ✅ `test/retry.ts` no longer a consumer. ✅ `readme.md` no longer untraced. New: `KyOptionsRegistry` (a mapped type over `KyOptions`'s keys) possibly-breaking, indirect: correct, its keys changed |
| [#801](https://github.com/sindresorhus/ky/pull/801) `5791b66` | Public: signature | `isKyError(e): e is HTTPError \| TimeoutError` widened to `… \| ForceRetryError` | non-breaking **body-only** on `isKyError` | ❌ the signature change was missed: the type predicate is printed as `boolean`, so the widened return type looks unchanged. Right export, wrong rule | ✅ **breaking** `return-type-changed`: `error is HTTPError<unknown> \| TimeoutError` → `… \| ForceRetryError` (problems 3+4). `test/retry.ts` moved from consumers to tests; 14 tests |
| [#781](https://github.com/sindresorhus/ky/pull/781) `84ff3b9` | Public: option type | `throwHttpErrors?: boolean` → `boolean \| ((status) => boolean)` | **breaking** `KyOptions`: member-type-changed; possibly-breaking `InternalOptions`; body-only `Ky` | ⚠️ change found, but **severity is wrong**: widening an *input* option can't break existing callers. ❌ same missing `Options` impact as #606 | ✅ `Options` now **breaking**, indirect via `KyOptions`, with consumers and tests. ⚠️ still **breaking** for a widened input option (problem 5, not fixed yet). ⚠️ `NormalizedOptions` now listed as indirect `uses-changed-export` (non-breaking): it mentions `Options`, but its own shape didn't change. Mild noise |
| [#827](https://github.com/sindresorhus/ky/pull/827) `ecdd45e` | Public: hook signatures | All 4 hook types go from positional params `(request, options, …)` to one `(state)` object; the state types gain `request`/`options`/`response`/`error` | 8 findings: the 4 hook types as **possibly-breaking** `type-changed`, the 3 state types as **possibly-breaking** `member-added-required`, body-only `Ky`. JSDoc example edits in 3 files correctly ignored | ✅ every changed export found. ⚠️ hooks **under-classified**: function-type aliases are compared as plain types, so removing parameters isn't called breaking. ⚠️ state types slightly over-classified (users only read them, so new members can't break them) | ✅ 3 hooks now **breaking** (`param-removed` + `param-type-changed`). ✅ `BeforeRetryHook` now non-breaking: its only change was renaming the parameter `options` → `state`, which isn't a contract change, so the old possibly-breaking was a false positive. `Hooks` listed as indirect (uses the 3 hooks). ⚠️ state types still possibly-breaking (problem 5) |
| [#773](https://github.com/sindresorhus/ky/pull/773) `836feb4` | Internal refactor | One line inside `Ky` stops double-wrapping a `Request` | non-breaking **body-only** on `Ky`; consumer `source/index.ts` | ✅ correct and quiet. ❌ no tests suggested (see issue A) | ✅ same finding, now with 14 tests (distance 2, through `source/index.ts`) |
| [#867](https://github.com/sindresorhus/ky/pull/867) `06375ef` | Internal fix | `deepMerge` now delegates to a new private `deepMergeInternal` that fixes `retry` merging (changes `ky.extend()` behaviour) | non-breaking `deepMerge`: body-only + internal-helper-changed (`deepMergeInternal`); **0 consumers, 0 tests** | ✅ the change is found and correctly called non-breaking. ❌ impact stops at the file: `validateAndMerge` (same file, exported, used by `index.ts`) calls `deepMerge`, so the public `extend()` path isn't shown | ✅ `validateAndMerge` and `mergeHooks` now reported as indirect via `deepMerge` (`uses-changed-export`), with consumers `source/index.ts` / `source/core/Ky.ts` and 16 tests. `deepMerge` itself correctly still 0 consumers |
| [#852](https://github.com/sindresorhus/ky/pull/852) `6d12e2d` | Docs-only | Typos in `readme.md` and in JSDoc comments in `types/options.ts` | 0 findings; `readme.md` listed as **untraced** | ✅ JSDoc-only edits correctly produce no finding. ⚠️ a Markdown file listed as an untraced blind spot is noise | ✅ 0 findings, and `readme.md` is no longer listed (problem 6) |
| [#850](https://github.com/sindresorhus/ky/pull/850) `b324279` | Test-only | Typo in `test/main.ts` | 0 findings | ✅ correct | ✅ unchanged: 0 findings |

### Tally

| | Before (`ce8f947`) | After (`5d96cd4`) |
|---|---|---|
| PRs where the main change was found | 7 / 8 (the miss: #801 type predicate) | **8 / 8** |
| PRs where the main change got the right rule | 6 / 8 (#801 body-only, #827 hooks as `type-changed`) | **8 / 8** |
| PRs with zero false "breaking" | 7 / 8 (the wrong one: #781 widened input option) | 7 / 8 at `5d96cd4`; **8 / 8** after variance (`7ff3bb2`) |
| Docs/test-only PRs correctly silent | 2 / 2 (plus one noisy `untraced` readme entry) | 2 / 2, no noise |
| PRs where DiffWatch suggested any test | **0 / 6** that changed source | **6 / 6** |
| Test files wrongly listed as consumers | 3 PRs (`test/retry.ts` in #606, #801, #827) | 0 |
| PRs with an incomplete consumer list | 3 / 8 (#606, #781, #867) | 0 / 8 |

## Problems found, most important first

| # | Problem | Seen in | Likely fix | Status |
|---|---|---|---|---|
| A | **Test files not recognized.** ky's tests are `test/*.ts` (no `.test.` suffix), so none were suggested, and some showed up as *consumers* instead (e.g. `test/retry.ts`) | all source PRs | Also treat files under top-level `test/`, `tests/`, `__tests__/`, `test-d/` folders as tests; later, read the test runner's config | ✅ fixed (problem 1, `9594fe0`, decision #26) |
| B | **Impact stops at the file boundary.** An export that uses a changed export *in the same file* isn't followed: `Options extends KyOptions`, `validateAndMerge` calls `deepMerge` | #606, #781, #867 | Extend the internal-helper idea (decision #5) to exported dependents: when export X changes, also walk from same-file exports that reference X | ✅ fixed (problem 2, `c8ce0d1`, decision #28) |
| C | **Function-type aliases compared as plain text.** `type Hook = (state) => …` falls into `type-changed` (possibly-breaking) instead of the function rules | #827 | In `signature.ts`, treat a type alias whose type node is a function type like a function | ✅ fixed (problems 3+4, `5d96cd4`, decision #29) |
| D | **Type predicates printed as `boolean`.** `e is A \| B` → `e is A \| B \| C` looks like no change | #801 | Print the return type from the signature's type predicate when there is one | ✅ fixed (problems 3+4, `5d96cd4`, decision #29) |
| E | **Severity ignores direction.** Widening an *input* type (options) is safe; adding members to an *output* type (hook state) is safe; both were flagged | #781, #827 | Revisit decision #15: classify by whether the type flows in (params/options) or out (return values) | ✅ fixed (problem 5, `b575886` + `be8a7f0` + `7ff3bb2`, decision #30): input/output from a walk over written types, widened/narrowed from the type checker; a type used both ways gets possibly-breaking with the reason |
| F | **Docs files reported as untraced.** `readme.md` can't affect code | #606, #781, #827, #852 | Ignore `*.md` (or list docs separately) instead of marking them untraced | ✅ fixed (problem 6, `36d8065`, decision #25) |

## Variance rerun (`7ff3bb2`)

Same 8 PRs after building problem 5 (decision #30), including the rule that a one-way-safe change to a type used **both** ways is possibly-breaking:

| PR | Change | Right? |
|---|---|---|
| #781 | `KyOptions` and `Options`: **breaking → possibly-breaking**. Reason: widened, and callers both pass it in and read it: safe for code that passes it in, but code that reads it may stop compiling | ✅ the false "breaking" from the first run is gone. "Possibly" is honest: `ky.extend(parent => …)` hands options back, and code like `const b: boolean = parent.throwHttpErrors` really breaks |
| #781, #606 | `InternalOptions`: possibly-breaking → **breaking** (its old and new types are unrelated) | ✅ #781 changes its `throwHttpErrors` from `boolean` to a function, and #606 drops `prefixUrl`; internal code reading them breaks. It is not exported from `index.ts`, so this is an internal contract (decision #10: severity describes the contract) |
| #606 | `KyOptionsRegistry`: possibly-breaking → **breaking** (read through `kyOptionKeys`, `prefixUrl` key removed) | ✅ |
| #827 | no change: the state types stay possibly-breaking | ✅ as designed. They flow both ways in ky (`Options` → `Hooks` → hook → state, and `Options` comes back out of `validateAndMerge` / `extend`), and for a new required member on a both-ways type the default (possibly-breaking) is the right answer |

How the directions were found (traced from the code, not assumed): `Options` goes **in** through `Ky.create(input, options)` and comes **out** of `validateAndMerge(...)`; `Hooks` sits inside `Options`, so hooks and their state types flow both ways too. A first attempt to take directions only from ky's entry file found nothing, because ky's only public value (`export default ky`) has no written type.

## New observations from the rerun

| # | Observation | Seen in | Idea |
|---|---|---|---|
| G | **Test lists are long and flat.** Every ky test imports `source/index.ts`, so any change reaching `index.ts` lists 14–16 tests at the same distance. That's correct under decision #6 (file-level walk after the first hop), but it doesn't help pick which tests to run first | every source PR | Rank tests that import the changed export *by name* (like `test/hooks.ts` for `Options`) above ones that only reach it through the entry point; later, check which names each test actually uses. **Fixed:** decision #33 (ranking + top 5) |
| H | **Indirect findings for types that only mention a changed type.** `NormalizedOptions` (#781) and `Hooks` (#827) get `uses-changed-export` because their declarations name a changed type, even when their own shape is unchanged | #781, #827 | Acceptable for now (non-breaking, and their consumers really are affected); group them under the direct finding if it gets noisy (decision #28's "Revisit if"). **Fixed:** hidden by default, `--show-mentions` to show (decision #35) |
| I | **Type aliases with defaults print expanded.** `request: KyRequest` prints as `{ json: <J>() => Promise<J>; } & Request` in #827 | #827 | Cosmetic: prefer the written type node's text when the alias is generic. **Fixed:** aliases print by name (decision #36) |

Not a problem in practice here: ky's `tsconfig.json` `extends` an npm package (decision #17 says we don't follow it), but every relative `./x.js` import still resolved correctly.

## Held-out set: results (`cba394c`)

16 PRs that were **not looked at** while building DiffWatch: 8 more from ky and 8 from [colinhacks/zod](https://github.com/colinhacks/zod) (a pnpm monorepo with heavy generic types). The PRs were picked by a fixed rule before any were run, and **nothing was fixed during this run**. The problems it exposed are listed at the end of this section as proposals, not fixes.

- **DiffWatch at:** `cba394c` (after fixes G, H, I and the public/internal label)
- **Selection rule:** the 8 most recent squash-merged `(#N)` commits that touch source code (`source/` in ky; `packages/zod/src` or `packages/mini/src` in zod), skipping the 8 dev-set ky PRs
- **ky** clone includes commits up to `e68ea7a`. **zod** is at `9758cb66`. Both clones are `--no-checkout`, and nothing in either repo was installed or run.
- **Speed:** ky 0.9–1.1 s per PR, zod 2.3–3.1 s per PR (zod has about 600 code files)
- **Test rank:** for each test file the PR itself changed, its position in DiffWatch's sorted test list. The text report shows the top 5.

Verdicts: ✅ correct · ❌ missed · ⚠️ noisy (true but unhelpful, or the wrong severity)

### ky (8 PRs)

| PR | What really changed | What DiffWatch reported | Correct | Missed | Noisy | PR's tests: rank |
|---|---|---|---|---|---|---|
| [#883](https://github.com/sindresorhus/ky/pull/883) `e68ea7a` | Logic inside `Ky` | `Ky` body-only (internal) | ✅ the change, right rule | — | — | 8, 10 of 16 |
| [#881](https://github.com/sindresorhus/ky/pull/881) `99644d0` | New `withProgress` helper used by stream code; JSDoc in `options.ts` | `streamRequest` / `streamResponse` internal-helper-changed; no options finding | ✅ both; ✅ JSDoc silent | the behaviour change behind the JSDoc can't be seen statically (expected) | — | 2, 15 |
| [#880](https://github.com/sindresorhus/ky/pull/880) `0bda554` | `deepMerge` gets a private helper; `KyInstance` JSDoc | `deepMerge` internal-helper-changed; `mergeHooks`, `validateAndMerge` uses-changed-export | ✅ | — | ⚠️ `mergeHooks` (mild) | 10 |
| [#877](https://github.com/sindresorhus/ky/pull/877) `294fe63` | `Ky` body; `ResponsePromise` doc | `Ky` body-only | ✅ | — | — | 10, 14 |
| [#874](https://github.com/sindresorhus/ky/pull/874) `3419113` | New file `core/retry-timing.ts` with new exports; `Ky` uses them | `Ky` body + internal-helper | ✅ | new exports in a new file have no finding (by design, decision #16) | — | 10, 14 |
| [#873](https://github.com/sindresorhus/ky/pull/873) `6edddd9` | New `QUERY` HTTP method: `requestMethods` tuple, `KyInstance.query`, `RequestHttpMethod` widened | `requestMethods` **breaking** type-changed (internal); `KyInstance` possibly-breaking member-added-required (public); `RequestHttpMethod` possibly-breaking (internal); `normalizeRetryOptions` helper; hidden: `HttpMethod`, `InternalOptions`, `NormalizedOptions`, `Options` | ✅ `KyInstance`, `RequestHttpMethod` rules, helper | ❌ the public impact is hard to see: `Options` (public) is **hidden** as mention-only, and `RequestHttpMethod` is labelled *internal* even though users reach it through `Options.method` | ⚠️ `requestMethods` called **breaking**: an internal const tuple gaining an element, which is only iterated | 2, 2, 10, 12 |
| [#870](https://github.com/sindresorhus/ky/pull/870) `b101251` | Comment only | 0 findings | ✅ | — | — | — |
| [#861](https://github.com/sindresorhus/ky/pull/861) `346f898` | New private helper in `Ky` | `Ky` internal-helper-changed | ✅ | — | — | 8 |

### zod (8 PRs)

| PR | What really changed | What DiffWatch reported | Correct | Missed | Noisy | PR's tests: rank |
|---|---|---|---|---|---|---|
| [#6790](https://github.com/colinhacks/zod/pull/6790) `c2f77758` | `ParsePayload` gains optional `stopped`; set in `$ZodType`'s run loop and in union/intersection/pipe helpers | **78 findings**: `ParsePayload` and `$ZodCatchCtx` member-added-optional (public), `$ZodType` body-only, `$ZodIntersection`/`$ZodPipe`/`$ZodUnion`/`$ZodXor` helper-changed, plus **70** `$Zod*` constructors with `uses-changed-export` (they all call `$ZodType.init`) | ✅ all 8 real changes, right rules, labelled public | ❌ no test of the PR | ⚠️ **70 findings** that only say "calls `$ZodType`, whose body changed" | intersection.test ❌ not listed; bundle-size.test ❌ |
| [#6789](https://github.com/colinhacks/zod/pull/6789) `d0e9ecbe` | `$ZodIntersectionDef.independent?`; new `allOf()` helper in `fromJSONSchema`; `ToJSONSchemaContext.independent` (required) | `$ZodIntersectionDef` member-added-optional; `ToJSONSchemaContext` possibly-breaking member-added-required; `fromJSONSchema` helper; `intersectionProcessor` body; `$ZodIntersection` body+helper; 5 uses-changed-export (`toJSONSchema`, `finalize`, …) | ✅ every change; possibly-breaking on `ToJSONSchemaContext` is fair (it is exported and public) | — | ⚠️ 5 cascade findings (`initializeContext` body change → its callers) | from-json-schema.test **1** |
| [#6765](https://github.com/colinhacks/zod/pull/6765) `d40c3299` | `memoizer` unwinds its stack on throw (private helper) | `memoizer` internal-helper-changed (public) | ✅ | ❌ cyclic-data.test not listed | — | ❌ |
| [#6772](https://github.com/colinhacks/zod/pull/6772) `43f0ef43` | Union issue reporting (private helpers) | `$ZodUnion`, `$ZodXor` helper-changed; `$ZodDiscriminatedUnion` uses-changed-export | ✅ | ❌ union.test, cyclic-data.test not listed | — | ❌ ❌ |
| [#6768](https://github.com/colinhacks/zod/pull/6768) `5c2b41f2` | `memoizer` rework (private helpers) | `memoizer`, `isBackEdge`, `isRecursiveSchema` helper-changed | ✅ | ❌ cyclic-data.test | — | ❌ |
| [#6764](https://github.com/colinhacks/zod/pull/6764) `2a343ed2` | `mergeValues(a, b)` gains optional `depth`, `open`; intersection uses it | `mergeValues` 2× param-added-optional (non-breaking); `$ZodIntersection` uses-changed-export; `$ZodTypes` hidden | ✅ right rule and severity | ❌ cyclic-data.test | — | ❌ |
| [#6763](https://github.com/colinhacks/zod/pull/6763) `41e286c2` | `memoizer` issue counting (private helper) | `memoizer` helper-changed | ✅ | ❌ cyclic-data.test | — | ❌ |
| [#6760](https://github.com/colinhacks/zod/pull/6760) `90bf57b8` | `__proto__` key guard: new `util.toPropertyKey`, generated code in `compile.ts`, `$ZodRecord` body, v3 `ParseStatus` body | `ParseStatus` body (v3), `$ZodRecord` body, `compileFn` helper, `compile` uses-changed-export | ✅ | new export `toPropertyKey` has no finding (by design); ❌ v3 and v4 record.test not listed | — | compile-differential.test **1**; record.test ×2 ❌ |

### Why zod's tests are missing

167 of zod's 197 test files import zod by **its own package name**: `import * as z from "zod/v4"`. That resolves through zod's own `package.json` `exports` (the `@zod/source` condition, switched on by `customConditions` in tsconfig), not through a relative path or a tsconfig `paths` alias. DiffWatch's graph does not resolve package self-references or workspace package names, so those imports are dead ends. Only 26 tests are reachable at all, and those import relative paths (`../index.js`).

### Tally

| | ky held-out | zod held-out |
|---|---|---|
| Every real changed export found | 8 / 8 | 8 / 8 (new exports aside, by design) |
| Right rule for the main change | 8 / 8 | 8 / 8 |
| PRs with zero false "breaking" | 7 / 8 (#873 `requestMethods`) | 8 / 8 |
| PRs where the PR's own test was listed at all | 7 / 7 source PRs | **2 / 8** |
| …and in the top 5 shown in the text report | **2 / 7** | 2 / 8 |
| PRs with noisy cascades (≥ 5 extra findings) | 0 / 8 | 2 / 8 (#6790: 70, #6789: 5) |
| Public/internal label right | 7 / 8 (#873 `RequestHttpMethod`) | 8 / 8 |

**Reading this honestly:** the contract engine (find the changed export, pick the rule and severity) held up on unseen PRs in both repos. The weak half is *test selection*. In ky the right test is listed but buried in an alphabetical tie. In zod it is mostly not reachable at all.

### Held-out problems, with proposed fixes in priority order (fixed after the run: see the rerun below)

| # | Problem | Seen in | Proposed fix |
|---|---|---|---|
| J | **Package self-imports and workspace packages aren't resolved.** `"zod/v4"` from inside zod is a dead end, so only 26 of 197 tests are reachable | zod: 6 of 8 PRs | When a bare specifier names a `package.json` in the repo (the file's own package or a workspace sibling), resolve its subpath through that package's `exports` with the same source-file guessing as entry points (decision #34). Use tsconfig `customConditions` (e.g. `@zod/source`) first, since they usually point at source. Still read-only. |
| K | **Test ranking ties.** When no test imports the changed name, all tests sit at the same distance and fall back to alphabetical order. Namespace imports (`import * as core`) also count as "imports the changed name", so 12 of 26 zod tests tie at the top | ky: 5 of 7 source PRs have the PR's test outside the top 5; zod: all | (1) Count only *named* imports for `importsChangedName`, not `*`/namespace. (2) Add a tie-breaker that is still deterministic: a test whose file name matches the changed file or export (`intersection.test.ts` ↔ `$ZodIntersection`, `retry.ts` ↔ `retry-timing.ts`) ranks first. This needs its own fixture before it is trusted. |
| L | **Body-only cascades.** A change inside `$ZodType`'s body gives 70 `uses-changed-export` findings, one per subclass that calls it. They add no information: the signature is the same, and their consumers are mostly the same files | zod #6790, #6789 | Treat `uses-changed-export` where every changed export it uses has an unchanged signature like mention-only (decision #35): hide it by default, count it under "Hidden", and show it with `--show-mentions`. Keep it shown when a used export's *signature* changed. |
| M | **Public impact through a public type is hidden.** `RequestHttpMethod` is used through `Options.method` but labelled internal. `Options` itself was hidden as mention-only | ky #873 | (1) Don't hide a mention-only finding that is *public* when the type it names had a possibly-breaking or breaking change. (2) Call an export "public via type" when a public export's signature names it. |
| N | **Internal const tuple called breaking.** `requestMethods` gained an element: technically a type change, but nothing outside ky sees it | ky #873 | Low priority: an *internal* finding whose only consumers read it (iterate or index) could drop to possibly-breaking. It needs the variance walk from decision #30 to cover const tuples. |
| O | **New exports are silent.** By design (decision #16). Seen twice; nothing broke either time | ky #874, zod #6760 | Keep. Maybe list them in one "Added" line so reviewers see the new public surface. |

## The 16 held-out PRs rerun after fixes M, N, J, K, L, O (`a595597`): now a dev-set result

Fixes M–O were made against these 16 PRs, so **this rerun is a development-set result**. It shows the fixes did what they were meant to. It is not an accuracy claim. The frozen "held-out, before fixes" table at the top doesn't change. The next honest number needs PRs from a third library.

| Fix | Decision | What changed on the 16 PRs |
|---|---|---|
| M: types public through a public type | #37 | ky #873: `RequestHttpMethod` is **public** through `Options` → `HttpMethod`. `Options`, `HttpMethod` and `NormalizedOptions` are shown again, because they're public and name a possibly-breaking type. Only the internal `InternalOptions` stays hidden |
| N: tuple append | #38 | ky #873: `requestMethods` is still **breaking** (decided: the severity was right under decision #30). The reason now reads "1 element was added at the end, so code that reads it may get a value its old element type does not include", not "unrelated types" |
| J: imports by package name | #39 | zod: 12 of the 13 PR test files are now reachable (was 2). The one left, `packages/treeshake/bundle-size.test.ts`, loads zod through a bundler at runtime (listed as untraced) |
| K: ranking | #40 | zod: the PR's own test is **rank 1** in 4 of 8 PRs (`intersection`, `from-json-schema`, `union`, `record` / `compile-differential`). The 4 memoizer PRs stay at rank 26–27: `cyclic-data.test.ts` shares no word with `memoizer`. ky: unchanged at 2 of 7 in the top 5, since its changes sit in `Ky.ts` (`ky` is too short to count as a word) |
| L: covered cascades | #41 | zod #6790: **78 → 8** shown findings (70 hidden as covered). #6789: 18 → 11. No dev-set report changed |
| O: added exports | #42 | ky #874 lists the 2 new exports of `core/retry-timing.ts`; zod #6760 lists `util.toPropertyKey` |

| Same 16 PRs | Held-out, before fixes (`cba394c`, frozen) | After fixes (`a595597`, dev-set) |
|---|---|---|
| Every real changed export found | 16/16 | 16/16 |
| PR's own test listed at all | 9/15 | 15/15 |
| PR's own test in the top 5 shown | 4/15 | 6/15 (ky 2/7, zod 4/8) |
| PRs with ≥ 5 noisy extra findings | 2/16 | 0/16 |
| Public/internal label right | 15/16 | 16/16 |
| Speed per PR | ky ~1 s, zod 2.3–3.1 s | ky 0.9–1.2 s, zod 2.3–3.3 s |

**Still weak:** test ranking when nothing in the names links the test to the change (ky's `Ky.ts`, zod's memoizer). Fixing that needs a different signal, for example which tests reach the changed lines *only* through this file. That idea should be tried against the next held-out set, not tuned on this one.

## Held-out set 2: Hono (pre-registered before running)

Written and committed **before** DiffWatch was run on any of these PRs, so the selection and the scoring can't follow the results.

- **Repo:** [honojs/hono](https://github.com/honojs/hono). A single package with about 40 subpath exports (`hono/jsx`, `hono/cors`), tests next to the source as `*.test.ts`, and heavy generic types. No PR from it was looked at while building DiffWatch.
- **DiffWatch at:** `68aec8a` (after fixes M–O). **Hono clone at:** `717dc17c`, `--no-checkout`. Nothing in Hono is installed or run.
- **Selection rule (same as held-out set 1):** the 8 most recent squash-merged `(#N)` commits that touch `src/`:
  `a325a491` (#5681), `d867b9de` (#5680), `79f23af6` (#5679), `a4b4e934` (#5678), `979ebdfd` (#5677), `dd30c11e` (#5676), `5704c751` (#5675), `c59d3dda` (#5673)
- **Scored on the same rows as the frozen table:** every real changed export found; right rule for the main change; no false "breaking"; PR's own test listed at all; PR's own test in the top 5 shown; PRs with ≥ 5 noisy extra findings; public/internal label right. Every verdict is checked by hand against the real diff.
- **No fixes during the run.** Problems found are listed as proposals, then stop at the gate.

### Hono results (`68aec8a`)

Speed: 2.0–2.1 s per PR (Hono has about 600 code files). Verdicts: ✅ correct · ❌ missed or wrong · ⚠️ noisy

| PR | What really changed | What DiffWatch reported | Correct | Missed / wrong | Noisy | PR's tests: rank |
|---|---|---|---|---|---|---|
| [#5681](https://github.com/honojs/hono/pull/5681) `a325a491` | Private helper in `utils/body.ts` also rejects `constructor.prototype` keys | `parseBody` internal-helper-changed, **internal** | ✅ rule | ❌ label: `hono/utils/body` is public through the `./utils/*` pattern export | — | body.test **1** of 112 |
| [#5680](https://github.com/honojs/hono/pull/5680) `d867b9de` | `onError` callback may return `void` as well as `Promise<void>` (3 helpers) | `stream`, `streamSSE`, `streamText` param-type-changed **non-breaking**, public | ✅ all 3; ✅ severity (widened what callers pass in) | — | — | stream.test **2**, sse.test **5** of 6 |
| [#5679](https://github.com/honojs/hono/pull/5679) `79f23af6` | `SSEStreamingApi.writeSSE` also rejects line breaks in `retry` | `SSEStreamingApi` body-only; `streamSSE` uses-changed-export (it adds the tests), public | ✅ | — | — | sse.test **5** of 6 |
| [#5678](https://github.com/honojs/hono/pull/5678) `a4b4e934` | One private helper (`childrenToStringToBuffer`) in `jsx/base.ts` | 4 internal-helper-changed (`JSXNode`, `JSXFragmentNode`, `jsxFn`, `renderChildren`) + 3 cascades (`Fragment`, `isUntrustedObject`, `jsx`); 7 hidden | ✅ every caller of the helper | ❌ label: `jsx` is **internal**, but `jsx/index.ts` (the `./jsx` entry) does `import { jsx } from './base'` then `export { jsx }`, which the public walk doesn't follow | ⚠️ 3 cascades (under the ≥ 5 bar) | index.test **1** of 24 |
| [#5677](https://github.com/honojs/hono/pull/5677) `979ebdfd` | `getMimeType` returns `undefined` for inherited names | `getMimeType` body-only, **internal** | ✅ | ❌ label (`./utils/*`) | — | mime.test **1** of 10 |
| [#5676](https://github.com/honojs/hono/pull/5676) `dd30c11e` | `basicAuth` throws if username/password aren't strings | `basicAuth` body-only, public | ✅ (a new runtime throw can't be seen in types) | ❌ the colocated `basic-auth/index.test.ts` ranks **last**: all 7 tests import `basicAuth` at distance 1, and its stem `index` is a stopword, so the alphabetical tie-break puts it after `adapters/` and `runtime-tests/` | — | index.test **7** of 7 |
| [#5675](https://github.com/honojs/hono/pull/5675) `5704c751` | Keep a `decodeURI` result so the bundler doesn't drop it | `createMountedRequest` body-only, **internal** | ✅ | ❌ label (`./utils/*`) | — | (PR changed no test) |
| [#5673](https://github.com/honojs/hono/pull/5673) `c59d3dda` | JWT `verify` accepts only the canonical signature encoding | `verify` body-only, **internal**; 1 cascade hidden | ✅ | ❌ label (`./utils/*`, and `./utils/jwt`) | — | jwt.test **1** of 7 |

Two good signs. The adapter tests import Hono by package name (`'hono/basic-auth'`, `'hono/streaming'`), and fix J resolves them, though it was built on zod. And no PR produced a flood of findings.

### Hono tally (held-out, frozen)

| Held-out set 2, before fixes (`68aec8a`) | Hono (8) |
|---|---|
| Every real changed export found | 8/8 |
| Right rule for the main change | 8/8 |
| PRs with no false "breaking" | 8/8 |
| PR's own test listed at all | 7/7 (#5675 changed no test) |
| PR's own test in the top 5 shown | 6/7 |
| PRs with ≥ 5 noisy extra findings | 0/8 |
| Public/internal label right | **3/8** |

### Hono problems, with proposed fixes in priority order (P, R, Q fixed: decisions #43–#45; S kept as is)

Ordered by the same categories as before: (1) wrong verdicts, (2) blocking measurement, (3) noise, (4) cosmetic.

| # | Category | Problem | Seen in | Proposed fix |
|---|---|---|---|---|
| P | 1 wrong verdict | **Subpath patterns are skipped.** Hono publishes `"./utils/*": "./dist/utils/*.js"`, so every `src/utils/**` file is public, but decision #34 skips `*` | #5681, #5677, #5675, #5673 | Map a pattern's target back to a source pattern (`./dist/utils/*.js` → `src/utils/*.ts`, with the same guesses as decision #34) and treat every code file it matches as an entry. Node's `*` matches across `/`, so `utils/jwt/jwt.ts` matches too. The same mapping would let J resolve `hono/utils/body` imports |
| R | 1 wrong verdict | **Import-then-export isn't a re-export.** `import { jsx } from './base'` + `export { jsx }` publishes `jsx`, but the public walk (decision #34) only follows `export … from` edges | #5678 | In the graph, mark an import edge whose bindings the importing file exports again under some name. Let the public walk follow those, under the exported name |
| Q | 2 measurement | **The colocated test loses ties.** When many tests import the name at the same distance, the alphabetical tie-break wins. The test in the *same folder* as the changed file is the most likely to be its test, but `index.test.ts` (stopword stem) and `sse.test.tsx` (3-letter stem) get no name match. And `runtime-tests/deno/stream.test.ts` was promoted because `streamSSE` contains `stream` | #5676, #5680, #5679 | Add "same folder as the changed file" as a ranking signal above `nameMatch` (decision #40). It is deterministic, free, and printed as a reason. Separately, consider matching only the changed *file* stem for `nameMatch`, not words inside the export name, which caused the `stream` promotion |
| S | 3 noise | One private helper gave 7 shown findings (4 real callers + 3 cascades that each add files) | #5678 | Keep for now. Each finding adds files, so decision #41 rightly keeps them. Revisit only if reviewers find it long |

### The 8 Hono PRs rerun after fixes P, R, Q (`c71c8c5`): now a dev-set result

Same PRs and same scoring as the frozen table above. The fixes were made *because of* these PRs, so this is a progress report, not a held-out measurement. Labels were checked by hand against the Hono source at each PR.

| PR | Change from the frozen run | PR's tests: rank |
|---|---|---|
| #5681 | `parseBody` now **public** (`./utils/*` pattern) ✅ | body.test **1** of 112 |
| #5680 | unchanged verdicts | sse.test **1** of 6, stream.test **1** of 5 (were 5 and 2) |
| #5679 | unchanged | sse.test **1** of 6 (was 5) |
| #5678 | `jsx`, `JSXNode`, `Fragment` now **public** (import-then-export in `jsx/index.ts`) ✅. `JSXFragmentNode`, `jsxFn`, `renderChildren` and `isUntrustedObject` stay internal, which is right: other files import them for use, and no entry re-exports them. Same 7 findings shown | index.test **1** of 23 (best over the findings) |
| #5677 | `getMimeType` now **public** ✅ | mime.test **1** of 10 |
| #5676 | unchanged verdict; the colocated test now ranks first (fix Q) | basic-auth/index.test **1** of 7 (was 7) |
| #5675 | `createMountedRequest` now **public** ✅ | (PR changed no test) |
| #5673 | `verify` now **public** ✅ | jwt.test **1** of 7 |

| Hono (8) | Held-out, before fixes (frozen, `68aec8a`) | Dev set, after P+R+Q (`c71c8c5`) |
|---|---|---|
| Every real changed export found | 8/8 | 8/8 |
| Right rule for the main change | 8/8 | 8/8 |
| PRs with no false "breaking" | 8/8 | 8/8 |
| PR's own test listed at all | 7/7 | 7/7 |
| PR's own test in the top 5 shown | 6/7 | 7/7 (and ranked 1st in 7/7) |
| PRs with ≥ 5 noisy extra findings | 0/8 | 0/8 |
| Public/internal label right | **3/8** | **8/8** |

## Packaging corpus: public-surface resolution on 26 libraries (decision #48)

Not a PR benchmark: it checks only the public/internal label's foundation, i.e. whether every subpath a package publishes maps to a source file. The 26 libraries in [`bench/corpus.json`](../bench/corpus.json) were picked for varied packaging, and their expected style was written down before the first run. `node scripts/corpus.mjs` clones each one shallowly (no checkout, nothing run), runs `diffwatch surface --json` on it and prints the table. No hand-checking: a failure is a published code subpath with no source file, or a repo with no published package at all. Private packages are not counted.

### Before fixes (frozen, DiffWatch at `c8e3296`)

| Repo | Style (expected) | SHA | Published packages | Subpaths | Unmapped | Public files |
|---|---|---|---|---|---|---|
| honojs/hono | explicit subpaths + subpath pattern | `717dc17c` | 9 | 85 | 0 | 199 |
| colinhacks/zod | monorepo, custom source condition | `9758cb66` | 2 | 11 | 0 | 210 |
| sindresorhus/ky | single entry, conditional exports | `35418888` | 1 | 1 | 0 | 18 |
| date-fns/date-fns | hundreds of explicit subpaths | `a9739fb3` | 4 | 753 | 3 | 765 |
| trpc/trpc | monorepo, explicit subpaths | `1aea2ef6` | 8 | 39 | 37 | 3 |
| TanStack/query | monorepo, conditional exports | `47bd4ff8` | 26 | 39 | 4 | 345 |
| pmndrs/zustand | explicit subpaths | `e76346b3` | 0 | 0 | 0 | 0 |
| pmndrs/jotai | explicit subpaths | `cee57633` | 1 | 7 | 0 | 31 |
| vitejs/vite | monorepo, conditional exports | `c126c33a` | 11 | 16 | 3 | 164 |
| vuejs/core | monorepo, main/module/types + exports | `5cef53d1` | 10 | 15 | 2 | 654 |
| remeda/remeda | single entry | `871241ca` | 1 | 1 | 0 | 164 |
| sindresorhus/got | single entry, exports string | `c196ad00` | 1 | 1 | 0 | 15 |
| supermacro/neverthrow | main/module/types only | `5ef3a018` | 0 | 0 | 0 | 0 |
| fabian-hiller/valibot | monorepo | `24fd586c` | 6 | 74 | 74 | 0 |
| drizzle-team/drizzle-orm | monorepo, many subpaths | `3bcb6a27` | 7 | 8 | 8 | 0 |
| h3js/h3 | conditional exports | `2f29b875` | 1 | 12 | 12 | 0 |
| unjs/ofetch | conditional exports, runtime-specific subpaths | `1dbc37fd` | 1 | 1 | 1 | 0 |
| Effect-TS/effect | monorepo, subpath patterns | `61f5f286` | 43 | 124 | 3 | 1485 |
| immerjs/immer | main/module/types + exports | `b80ac347` | 1 | 1 | 0 | 16 |
| reduxjs/redux-toolkit | monorepo, subpaths, typesVersions | `78e9a12f` | 7 | 11 | 4 | 67 |
| mswjs/msw | conditional exports + typesVersions | `77c08f3e` | 1 | 12 | 1 | 46 |
| vercel/swr | explicit subpaths + typesVersions | `8148ef01` | 1 | 6 | 0 | 34 |
| sindresorhus/type-fest | types only (.d.ts source) | `50dae0b4` | 1 | 2 | 2 | 0 |
| elysiajs/elysia | subpath patterns | `e212071a` | 1 | 30 | 0 | 32 |
| jquense/yup | main/module/types | `ff31eee8` | 0 | 0 | 0 | 0 |
| statelyai/xstate | monorepo, subpaths | `8d42e248` | 17 | 36 | 36 | 36 |

**Result: 9 of 26 repos fully mapped; 57 failures (packages with an unmapped subpath, or repos with no published package).** All failures share the same weakness: the guess from build output back to source (decision #34) only knew `dist/x.js` → `src/x.ts`. Grouped by cause:

| # | Cause | Example | Repos | Fix |
|---|---|---|---|---|
| T | `main`/`types` written without `./` were ignored (`"main": "lib/index.js"`). Node accepts them | yup, neverthrow: no package found at all | yup, neverthrow, redux-toolkit, vue | Accept them in `main`/`types`/`typings` (not in `exports`, where Node requires `./`) |
| U | `.mjs`/`.cjs`/`.d.mts`/`.d.cts` output was only mapped to `.mts`/`.cts`, never to `.ts` | `./dist/index.mjs` → `src/index.ts` | trpc, valibot, h3, ofetch, drizzle, redux-toolkit | Every JS output extension can come from `.ts`/`.tsx` (and its own `.mts`/`.cts`) |
| V | Bundler format names: `index.cjs.js`, `index.esm.js`, `xstate.development.esm.js` | `dist/index.es.js` → `src/index.ts` | neverthrow, xstate, vue | Strip a known format word before the extension |
| W | Output not one folder deep: `build/modern/production.js`, root `./index.cjs`, `dist/node/module-runner.js` from `src/module-runner/index.ts` | `./index.mjs` → `src/index.ts` | TanStack, drizzle, vite | Try stripping every leading folder, `src/` for root files, and `x/index` for `x` |
| X | A hand-written `.d.ts` *is* the source | type-fest `./index.d.ts` | type-fest, vite, msw, effect, vue | A `.d.ts` target that exists in the repo maps to itself |
| Y | The bundle is named after the package, not a source file | xstate `dist/xstate-fsm.cjs.js` (from `preconstruct.entrypoints`), vue `dist/compiler-sfc.cjs.js` | xstate, vue | Read Preconstruct's `entrypoints`; otherwise, `.` falls back to `src/index.ts` |
| Z | Unguessable from package.json alone: the repo publishes a generated package.json (zustand's root is `private`), or the output is renamed (vite `./internal` from `src/node/internalIndex.ts`) | | zustand, vite | Not guessed: `.diffwatch.yml` (decision #47) is the answer, and `surface` makes it visible |

### After fixes T–Y (DiffWatch at `0255d8c`; same repo SHAs)

| Repo | Style (expected) | SHA | Published packages | Subpaths | Unmapped | Public files |
|---|---|---|---|---|---|---|
| honojs/hono | explicit subpaths + subpath pattern | `717dc17c` | 9 | 85 | 0 | 199 |
| colinhacks/zod | monorepo, custom source condition | `9758cb66` | 2 | 11 | 0 | 210 |
| sindresorhus/ky | single entry, conditional exports | `35418888` | 1 | 1 | 0 | 18 |
| date-fns/date-fns | hundreds of explicit subpaths | `a9739fb3` | 4 | 753 | 3 | 765 |
| trpc/trpc | monorepo, explicit subpaths | `1aea2ef6` | 7 | 38 | 0 | 280 |
| TanStack/query | monorepo, conditional exports | `47bd4ff8` | 26 | 39 | 0 | 347 |
| pmndrs/zustand | explicit subpaths | `e76346b3` | 0 | 0 | 0 | 0 |
| pmndrs/jotai | explicit subpaths | `cee57633` | 1 | 7 | 0 | 31 |
| vitejs/vite | monorepo, conditional exports | `c126c33a` | 4 | 7 | 1 | 66 |
| vuejs/core | monorepo, main/module/types + exports | `5cef53d1` | 14 | 19 | 0 | 743 |
| remeda/remeda | single entry | `871241ca` | 1 | 1 | 0 | 164 |
| sindresorhus/got | single entry, exports string | `c196ad00` | 1 | 1 | 0 | 15 |
| supermacro/neverthrow | main/module/types only | `5ef3a018` | 1 | 1 | 0 | 3 |
| fabian-hiller/valibot | monorepo | `24fd586c` | 6 | 74 | 37 | 608 |
| drizzle-team/drizzle-orm | monorepo, many subpaths | `3bcb6a27` | 8 | 9 | 0 | 59 |
| h3js/h3 | conditional exports | `2f29b875` | 1 | 12 | 0 | 62 |
| unjs/ofetch | conditional exports, runtime-specific subpaths | `1dbc37fd` | 1 | 1 | 0 | 5 |
| Effect-TS/effect | monorepo, subpath patterns | `61f5f286` | 43 | 124 | 0 | 1488 |
| immerjs/immer | main/module/types + exports | `b80ac347` | 1 | 1 | 0 | 16 |
| reduxjs/redux-toolkit | monorepo, subpaths, typesVersions | `78e9a12f` | 6 | 10 | 3 | 67 |
| mswjs/msw | conditional exports + typesVersions | `77c08f3e` | 1 | 12 | 0 | 47 |
| vercel/swr | explicit subpaths + typesVersions | `8148ef01` | 1 | 6 | 0 | 36 |
| sindresorhus/type-fest | types only (.d.ts source) | `50dae0b4` | 1 | 2 | 0 | 311 |
| elysiajs/elysia | subpath patterns | `e212071a` | 1 | 30 | 0 | 32 |
| jquense/yup | main/module/types | `ff31eee8` | 1 | 1 | 0 | 22 |
| statelyai/xstate | monorepo, subpaths | `8d42e248` | 17 | 36 | 0 | 240 |

**Result: 21 of 26 repos fully mapped (was 9). 9 failures (was 57), all in group Z: none could be fixed by a better guess.**

**One counting rule changed after seeing the results, so this table is not directly comparable to the frozen one.** Before fix T, packages whose `"main"` lacked `./` were invisible. Fix T made 19 example and benchmark *apps* appear as new failures with an unmapped `.` (swr's 16 `examples/*`, 2 date-fns examples, hono `benchmarks/jsx`). They aren't libraries, and DiffWatch labelling everything in them internal is right. The corpus now skips packages inside an `example(s)`/`benchmark(s)`/`playground(s)`/`demo(s)`/`fixtures` folder and prints them in a "Not counted" list instead of hiding them. In all it skips 34 packages in 6 repos, including vite's 10 playground and fixture packages, which mostly mapped fine. That is why vite's row went from 11 packages to 4.

**Spot check of the new mappings** (`corpus-results.json`), since the corpus only checks that a file was found, not that it is the right one:
- Right:
  - `xstate/fsm` → `src/fsm/index.ts`, from Preconstruct's list; `src/fsm.ts` also exists.
  - `@trpc/server/adapters/fetch` → `src/adapters/fetch/index.ts`.
  - `@vue/compiler-sfc` → `src/index.ts`.
  - `@tanstack/react-query-devtools/production` → `src/production.ts`.
  - `vite/module-runner` → `src/module-runner/index.ts`.
  - `vite/client` → `client.d.ts`.
  - `type-fest` → `index.d.ts`.
  - `@valibot/i18n/ar` → `src/ar.ts`.
  - drizzle, yup, neverthrow, ofetch: `src/index.ts`.
- Wrong (found in this check, then fixed):
  - `@valibot/i18n/ar/*` matched 40 files, including `scripts/build-npm.ts`, through an old pattern bug that fix U exposed. It is now unmapped: those files are generated by a build script.

Remaining failures (all Z; `.diffwatch.yml` is the answer for each):

| Repo | Package | Unmapped | Why no guess can find it |
|---|---|---|---|
| zustand | (none) | everything | The root package.json is `private`; the build writes the published one into `dist/` |
| vite | `vite` | `./internal` | Built from `src/node/internalIndex.ts`, a renamed entry |
| valibot | `@valibot/i18n` | `.`, `./es`, 35 × `./xx/*` | A build script generates the root index and the per-message files. `./es` is ambiguous (Spanish, or the ES-module build folder) |
| valibot | `@valibot/zod-to-valibot` | `.` | Built from `src/transform/index.ts` |
| redux-toolkit | `toolkit-query`, `toolkit-query-react`, `toolkit-react` | `.` | Shim package.json files inside another package, pointing at `../dist/…` |
| date-fns | `@date-fns/tz`, `@date-fns/utc` | `./date`, `./date/mini` | The target names a `.ts` file, but the source is `src/date/mini.js` + a hand-written `.d.ts` |

## Packaging corpus, third run (2026-12-08): checking mappings, not only counts

The corpus counts a subpath as mapped when *some* source file was found, so a wrong file counts as a success. Checking the mappings by hand found one: `@date-fns/tz` `./date` → `pkgs/tz/src/index.ts`, the package's own root. Its target `./date/index.ts` lost its non-build folder `date/` and landed on `src/index.ts` (audit finding A2).

Three general fixes (decision #58, tests Z1–Z3):
- **Z1:** only build folders are ever dropped from a target, never a first folder like `date/`.
- **Z2:** a target is also tried under `src/` and `source/` with its folders kept, and a `.ts` target may be JS source with a hand-written `.d.ts`.
- **Z3:** a target starting with `../` is guessed from the folder it points into.

Method: the full corpus (same 26 clones, same SHAs) was run before and after, and every one of the 1,488 subpath mappings was compared.

| | Before | After |
|---|---|---|
| Repos fully mapped | 21 of 26 | **23 of 26** |
| Failures | 9 | **4** |
| Mappings changed | | 8 of 1,488 |
| Mappings lost | | **0** |

All 8 changes were checked by hand:
- `@date-fns/tz` `./date`: `src/index.ts` (wrong) → `src/date/index.js` (right).
- `@date-fns/tz` `./date/mini`, `@date-fns/utc` `./date` and `./date/mini`: unmapped → their `src/date/*.js` (JS + hand-written `.d.ts`).
- redux-toolkit's three shim packages (`toolkit-query`, `toolkit-query-react`, `toolkit-react`): unmapped → `src/query/index.ts`, `src/query/react/index.ts`, `src/react/index.ts`. These are exactly the files the parent `@reduxjs/toolkit` maps for `./query`, `./query/react` and `./react`.
- date-fns example app `node-esm` (not counted): unmapped → `example.js` (`main` names `example.ts`).

Remaining failures. None of these can be fixed by a general rule; `.diffwatch.yml` covers each:

| Repo | Package | Why |
|---|---|---|
| zustand | (none) | The published package.json is generated into `dist/` |
| vite | `vite` `./internal` | The entry is built from `path.join(nodeSourceDir, 'internalIndex.ts')` in `rolldown.config.ts`. Reading it means evaluating code, which DiffWatch never does |
| valibot | `@valibot/zod-to-valibot` `.` | The single tsdown entry `./src/transform/index.ts` is a string literal and could be read. But a rule for one config format and one layout would be library-specific; this is left for `.diffwatch.yml` |
| valibot | `@valibot/i18n` | Generated by a build script |

Not measured yet: whether the mapped file is right for **every** mapping, not just the changed ones. Each run's spot check covers only what changed. A full labeled check is part of the Phase 3 benchmark.

## Resource use and limits (2026-12-08, decision #61)

Measured on an M-series Mac with Node 24. Time and peak memory come from `/usr/bin/time -l`, and the worker thread runs inside the same process, so its memory is counted. Each repo is a shallow `--no-checkout` clone at the SHA in the corpus table.

| Run | Code files | Code size | Time | Peak memory (RSS) |
|---|---|---|---|---|
| `surface`, hono | 462 | 2 MB | 1.0 s | 413 MB |
| `surface`, vite | 1,705 | 3 MB | 1.1 s | 439 MB |
| `surface`, vue core | 529 | 4 MB | 1.2 s | 455 MB |
| `surface`, TanStack Query | 2,344 | 7 MB | 1.9 s | 613 MB |
| `surface`, Effect | 3,480 | 58 MB | 9.4 s | 2.2 GB |
| `analyze`, Effect, one added export, default limits (5 files over 1 MB skipped) | 3,475 parsed | 46 MB | 23 s | 4.0 GB |
| `analyze`, same, `--max-file-size 8192` (all parsed) | 3,480 | 58 MB | 89 s | 3.8 GB |

The Effect probe commit was made in the local clone with git plumbing: a temporary index and `commit-tree`, no checkout. It adds one export to `packages/effect/src/Effect.ts`.

What the numbers set:
- **File size, 1 MB:** the largest hand-written file in the corpus is 194 KB. All five files over 1 MB are generated (`Generated.ts` API clients, `httpApiScalar.ts`). Parsing them made the Effect run about 4× slower (89 s instead of 23 s), and the answer was the same. When they are skipped, the report says so and is marked incomplete.
- **Heap, 4 GB:** Effect, the largest repo measured, peaks just under 4 GB for base and head together. A repo bigger than that gets an incomplete report rather than a crash.
- **Code size, 100 MB per snapshot, and 20,000 code files:** about twice Effect's size and file count. These are refused before anything is read.
- **Time, 10 minutes:** about 25× the slowest run measured. This limit only stops a runaway.
- **Not measured yet:** a GitHub-hosted runner, which has less memory than this Mac (7 GB for private repos). The next sandbox run records it.

## Reproduce

```bash
git clone --no-checkout https://github.com/sindresorhus/ky.git /tmp/ky
pnpm build
pnpm diffwatch analyze --repo /tmp/ky --base 1f2ad7f~1 --head 1f2ad7f
```

Packaging corpus: `pnpm build && node scripts/corpus.mjs` (clones into `bench/repos/corpus/`, git-ignored; each repo's SHA is in the table).

The 8 dev-set PR SHAs: `1f2ad7f 5791b66 84ff3b9 ecdd45e 836feb4 06375ef 6d12e2d b324279`. Held-out ky: `e68ea7a 99644d0 0bda554 294fe63 3419113 6edddd9 b101251 346f898`. Held-out zod (`git clone --no-checkout https://github.com/colinhacks/zod.git`): `c2f77758 d0e9ecbe d40c3299 43f0ef43 5c2b41f2 2a343ed2 41e286c2 90bf57b8`, run with DiffWatch at `cba394c`. For the before → after column, both `ce8f947` and `5d96cd4` were built and run with `--json` on each.
