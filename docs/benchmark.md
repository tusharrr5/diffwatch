# Benchmark: DiffWatch on real merged PRs

First run of DiffWatch on a real repository, to see where Phase 1 holds up and where it doesn't.
Every verdict below was checked by hand against the PR's actual diff.

- **Repo:** [sindresorhus/ky](https://github.com/sindresorhus/ky) (HTTP client, ~25 source files, plain TS, `source/index.ts` entry point, tests in `test/*.ts`)
- **ky at:** `3541888` (tag 2.2.0) · **DiffWatch at:** `a0a45d3`
- **How:** each PR is a squash-merged commit, analyzed as `--base <sha>~1 --head <sha>`. Clone is `--no-checkout`; nothing in ky was installed or run.
- **Speed:** 0.7–0.9 s per PR (two snapshots + type checker on changed exports only).

## Results

Verdicts: ✅ right finding · ❌ missed (false negative) · ⚠️ wrong or noisy (false positive / wrong severity)

| PR | Category | What really changed | What DiffWatch reported | Verdict |
|---|---|---|---|---|
| [#606](https://github.com/sindresorhus/ky/pull/606) `1f2ad7f` | Public: renamed option | `prefixUrl` option renamed to `prefix`; new `baseUrl` option | **breaking** `KyOptions`: `prefixUrl` removed, `prefix`/`baseUrl` added (optional). **breaking** `NormalizedOptions`: `prefixUrl` removed, `prefix` added. Body-only on `Ky` and `kyOptionKeys`; `InternalOptions` type-changed | ✅ the break is found and correctly called breaking. ❌ the public `Options` interface (which `extends KyOptions` in the same file) is not flagged and `KyOptions` shows **0 consumers**, so users of `Options` are missing. ❌ no tests suggested |
| [#801](https://github.com/sindresorhus/ky/pull/801) `5791b66` | Public: signature | `isKyError(e): e is HTTPError \| TimeoutError` widened to `… \| ForceRetryError` | non-breaking **body-only** on `isKyError` | ❌ the signature change was missed: the type predicate is printed as `boolean`, so the widened return type looks unchanged. Right export, wrong rule |
| [#781](https://github.com/sindresorhus/ky/pull/781) `84ff3b9` | Public: option type | `throwHttpErrors?: boolean` → `boolean \| ((status) => boolean)` | **breaking** `KyOptions`: member-type-changed; possibly-breaking `InternalOptions`; body-only `Ky` | ⚠️ change found, but **severity is wrong**: widening an *input* option can't break existing callers. ❌ same missing `Options` impact as #606 |
| [#827](https://github.com/sindresorhus/ky/pull/827) `ecdd45e` | Public: hook signatures | All 4 hook types go from positional params `(request, options, …)` to one `(state)` object; the state types gain `request`/`options`/`response`/`error` | 8 findings: the 4 hook types as **possibly-breaking** `type-changed`, the 3 state types as **possibly-breaking** `member-added-required`, body-only `Ky`. JSDoc example edits in 3 files correctly ignored | ✅ every changed export found. ⚠️ hooks **under-classified**: function-type aliases are compared as plain types, so removing parameters isn't called breaking. ⚠️ state types slightly over-classified (users only read them, so new members can't break them) |
| [#773](https://github.com/sindresorhus/ky/pull/773) `836feb4` | Internal refactor | One line inside `Ky` stops double-wrapping a `Request` | non-breaking **body-only** on `Ky`; consumer `source/index.ts` | ✅ correct and quiet. ❌ no tests suggested (see issue A) |
| [#867](https://github.com/sindresorhus/ky/pull/867) `06375ef` | Internal fix | `deepMerge` now delegates to a new private `deepMergeInternal` that fixes `retry` merging (changes `ky.extend()` behaviour) | non-breaking `deepMerge`: body-only + internal-helper-changed (`deepMergeInternal`); **0 consumers, 0 tests** | ✅ the change is found and correctly called non-breaking. ❌ impact stops at the file: `validateAndMerge` (same file, exported, used by `index.ts`) calls `deepMerge`, so the public `extend()` path isn't shown |
| [#852](https://github.com/sindresorhus/ky/pull/852) `6d12e2d` | Docs-only | Typos in `readme.md` and in JSDoc comments in `types/options.ts` | 0 findings; `readme.md` listed as **untraced** | ✅ JSDoc-only edits correctly produce no finding. ⚠️ a Markdown file listed as an untraced blind spot is noise |
| [#850](https://github.com/sindresorhus/ky/pull/850) `b324279` | Test-only | Typo in `test/main.ts` | 0 findings | ✅ correct |

### Tally

| | Count |
|---|---|
| PRs where the main change was found | 7 / 8 (the miss: #801 type predicate) |
| PRs with zero false "breaking" | 7 / 8 (the wrong one: #781 widened input option) |
| Docs/test-only PRs correctly silent | 2 / 2 (plus one noisy `untraced` readme entry) |
| PRs where DiffWatch suggested any test | **0 / 6** that changed source: the biggest gap |
| PRs with an incomplete consumer list | 3 / 8 (#606, #781, #867: same-file dependents not followed) |

## Problems found, most important first

| # | Problem | Seen in | Likely fix |
|---|---|---|---|
| A | **Test files not recognized.** ky's tests are `test/*.ts` (no `.test.` suffix), so none were suggested, and some showed up as *consumers* instead (e.g. `test/retry.ts`) | all source PRs | Also treat files under top-level `test/`, `tests/`, `__tests__/`, `test-d/` folders as tests; later, read the test runner's config |
| B | **Impact stops at the file boundary.** An export that uses a changed export *in the same file* isn't followed: `Options extends KyOptions`, `validateAndMerge` calls `deepMerge` | #606, #781, #867 | Extend the internal-helper idea (decision #5) to exported dependents: when export X changes, also walk from same-file exports that reference X |
| C | **Function-type aliases compared as plain text.** `type Hook = (state) => …` falls into `type-changed` (possibly-breaking) instead of the function rules | #827 | In `signature.ts`, treat a type alias whose type node is a function type like a function |
| D | **Type predicates printed as `boolean`.** `e is A \| B` → `e is A \| B \| C` looks like no change | #801 | Print the return type from the signature's type predicate when there is one |
| E | **Severity ignores direction.** Widening an *input* type (options) is safe; adding members to an *output* type (hook state) is safe; both were flagged | #781, #827 | Revisit decision #15: classify by whether the type flows in (params/options) or out (return values) |
| F | **Docs files reported as untraced.** `readme.md` can't affect code | #606, #781, #827, #852 | Ignore `*.md` (or list docs separately) instead of marking them untraced |

Not a problem in practice here: ky's `tsconfig.json` `extends` an npm package (decision #17 says we don't follow it), but every relative `./x.js` import still resolved correctly.

## Reproduce

```bash
git clone --no-checkout https://github.com/sindresorhus/ky.git /tmp/ky
pnpm build
pnpm diffwatch analyze --repo /tmp/ky --base 1f2ad7f~1 --head 1f2ad7f
```
