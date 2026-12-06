# Benchmark: DiffWatch on real merged PRs

First run of DiffWatch on a real repository, to see where Phase 1 holds up and where it doesn't.
Every verdict below was checked by hand against the PR's actual diff.

> **This is the development set.** These 8 ky PRs were used to find problems, and the fixes were checked against them. Results on them are a progress report, not an accuracy claim: an analyzer tuned on the PRs it is scored on will look better than it is. Accuracy is measured on the **held-out set** below (8 other ky PRs and 8 zod PRs), which no fix was made against.

- **Repo:** [sindresorhus/ky](https://github.com/sindresorhus/ky) (HTTP client, ~25 source files, plain TS, `source/index.ts` entry point, tests in `test/*.ts`)
- **ky at:** `3541888` (tag 2.2.0) · **DiffWatch at:** `ce8f947` (first run) → `5d96cd4` (after fixing problems 1–4 and 6) → `7ff3bb2` (after variance, problem 5), same 8 PRs
- **How:** each PR is a squash-merged commit, analyzed as `--base <sha>~1 --head <sha>`. Clone is `--no-checkout`; nothing in ky was installed or run.
- **Speed:** 0.7–0.9 s per PR at `ce8f947`; 0.5–1.1 s after the fixes.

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

## Reproduce

```bash
git clone --no-checkout https://github.com/sindresorhus/ky.git /tmp/ky
pnpm build
pnpm diffwatch analyze --repo /tmp/ky --base 1f2ad7f~1 --head 1f2ad7f
```

The 8 PR SHAs: `1f2ad7f 5791b66 84ff3b9 ecdd45e 836feb4 06375ef 6d12e2d b324279`. For the before → after column, both `ce8f947` and `5d96cd4` were built and run with `--json` on each.
