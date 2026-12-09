# DiffWatch

[![CI](https://github.com/tusharrr5/diffwatch/actions/workflows/ci.yml/badge.svg)](https://github.com/tusharrr5/diffwatch/actions/workflows/ci.yml)

**Tells you what a TypeScript pull request could break — which exported contracts changed, who depends on them, and which tests to run — with the dependency path as evidence for every claim.**

Website, with recorded reports on real pull requests: **https://tusharrr5.github.io/diffwatch/**

<p align="center">
  <a href="https://github.com/tusharrr5/diffwatch/pull/2#issuecomment-7463397546"><img src="docs/images/pr-comment.png" width="520" alt="DiffWatch's comment on a pull request: a renamed internal function shown as breaking with all callers updated in the PR, a non-breaking change with its affected files and tests, and a Not useful? link under each finding"></a>
  <br>
  <sub>DiffWatch commenting on its own test PR (<a href="https://github.com/tusharrr5/diffwatch/pull/2">#2</a>): an internal function was renamed and every caller was updated in the same PR.</sub>
</p>

## The problem

A one-line change to an exported type or function can break code three files away, and code review rarely sees that far. Reviewers look at the diff; the damage is in the files that *aren't* in the diff. "Run all tests" is slow, "run the tests next to the changed file" misses things, and "it compiles" says nothing about published packages whose users aren't in your repo.

DiffWatch reads two git refs and answers three questions for each changed export:

1. **What changed in its contract?** (a parameter removed, a return type widened, a required member added…) and how bad that is.
2. **Who depends on it?** Every file that imports it, through barrel files, tsconfig path aliases and the package's own name.
3. **Which tests reach it?** Nearest first.

Every answer comes with the import path that connects it, so you can check it instead of trusting it.

## How it works

```
diff → symbols → contracts → consumers → tests → report
```

1. **Diff** — `git diff` between base and head: changed files and line ranges. Files are read from git's object store; nothing is checked out.
2. **Symbols** — maps changed lines to the exported functions, classes, types, interfaces and consts that contain them, plus same-file exports that *use* them (marked *indirect*).
3. **Contracts** — compares each export's public signature at base vs head with the TypeScript type checker: removed/renamed exports, parameters, return types (including type predicates), object shapes. Severity depends on **variance**: widening an input or narrowing an output is safe; the opposite breaks callers.
4. **Consumers** — one import/export graph of the repo, following re-exports through `index.ts` barrels, tsconfig `paths` aliases and imports by the package's own name. Each finding is labelled **public** (an entry point in `package.json` re-exports it, so users outside the repo may depend on it) or **internal**.
5. **Tests** — test files that reach the change through the graph (found by suffix, folder, or your vitest/jest/ava config). Tests that import the changed export by name come first, then the nearest; the text report shows the top 5.
6. **Report** — Markdown-friendly text, or `--json`. Same input, byte-identical output. An internal breaking change whose every importing file and test was updated in the same PR is shown as "breaking (internal) · all callers updated in this PR" and left out of the headline's breaking count.

More detail: [docs/architecture.md](docs/architecture.md) · design choices: [docs/decisions.md](docs/decisions.md).

## Quick start

Requires Node 20+ and pnpm. DiffWatch is not on npm yet; run it from a clone:

```bash
git clone https://github.com/tusharrr5/diffwatch.git
cd diffwatch
pnpm install
pnpm build
pnpm diffwatch analyze --repo /path/to/your-ts-repo --base main --head my-branch
```

All the ways to run it (CLI, Action, App, website preview) are in [docs/INSTALL.md](docs/INSTALL.md).

Add `--json` for machine-readable output. Two kinds of finding are hidden by default and listed by id at the end: exports that only *name* a changed type in their own types, and cascades whose every affected file and test is already listed by the export they use. `--show-mentions` reports the first kind in full, `--show-hidden` both. Exit code 2 means DiffWatch itself failed (bad ref, not a git repo). Exit code 3 means the report is **incomplete**: a resource limit was hit, so findings may be missing. `--timeout <seconds>` (600), `--max-memory <mb>` (4096) and `--max-file-size <kb>` (1024) set the limits.

Optional extras:

- **`--risk`** adds a review-risk heuristic: points from size, spread, confirmed reach, untested breaks and file history, with the evidence. It is a ranking signal, not a probability (Q6 in the benchmark results).
- **`--explain`** adds a plain-words summary of breaking findings. It is written from the report unless you set `ANTHROPIC_API_KEY` **and** pass `--repo-public`. Then Claude rewords the findings' facts (never file contents), and any sentence it can't trace to a finding is replaced by the report's own.

### Checking and overriding what counts as public

`pnpm diffwatch surface --repo <path>` lists what each package publishes, mapped to source files, and flags any published subpath it couldn't map. Findings behind an unmapped subpath would be wrongly labelled internal. If the mapping is wrong, add `.diffwatch.yml` at the repo root. Its list replaces package.json's entry points:

```yaml
entryPoints:
  - src/index.ts
  - "src/plugins/*.ts"
```

## On pull requests (GitHub Action)

Add `.github/workflows/diffwatch.yml`:

```yaml
name: DiffWatch
on:
  pull_request:
permissions:
  contents: read
  checks: write
  pull-requests: write
# Optional: a new push cancels the run for the old commit.
concurrency:
  group: diffwatch-${{ github.event.pull_request.number }}
  cancel-in-progress: true
jobs:
  diffwatch:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: tusharrr5/diffwatch@v0
```

`@v0` follows the latest `v0.x.y` release, so you get fixes without editing the workflow. Pin `@v0.1.1` (or a commit SHA) for a version that never changes. Don't use `@main`: it is where unreleased work lands, and only this repo's own dogfood workflow runs it.

Each PR gets:

- a **DiffWatch** Check Run: success when nothing breaks, neutral when something does;
- one comment with the report, edited in place on every push, with a "Not useful?" link under each finding that opens a prefilled issue here. For a private repo the link names no file, symbol, repo or PR, only a stable reference such as `function finding 3f9a…`;
- the full report in the run's job summary.

Inputs (all optional):

| Input | Default | What it does |
|---|---|---|
| `fail-on-breaking` | `'false'` | `'true'` makes the Check Run fail, not just go neutral, on a breaking change |
| `github-token` | `${{ github.token }}` | Token used to post. It needs the `checks: write` and `pull-requests: write` permissions shown above |
| `timeout-seconds` | `600` | Stop the analysis after this long |
| `max-memory-mb` | `4096` | Stop the analysis if its heap grows past this. This limits the V8 heap, not the process: peak memory (RSS) runs about 300 MB higher. Size the runner for both |
| `max-file-size-kb` | `1024` | Don't parse code files larger than this (usually generated code) |
| `ai-explanations` | `'false'` | `'true'` adds a plain-words summary of breaking findings. It is written from the report, or by Claude for a **public** repository when `anthropic-api-key` is set. Only finding facts are sent, never file contents. Every AI sentence is checked against the findings, and replaced if it doesn't match |
| `anthropic-api-key` | `''` | Your own key, from a repository secret: `${{ secrets.ANTHROPIC_API_KEY }}`. It is unused unless `ai-explanations` is on and the repository is public. Fork PRs get no secrets, so they fall back to the report's wording |

When a limit is hit, the report starts with **INCOMPLETE ANALYSIS**, names the limit and what may be missing, and the Check Run is never green. With `fail-on-breaking: 'true'` it fails.
If the token can't post (no `checks: write`, or a Dependabot PR), the run warns and names the missing permission instead of failing; the report is still in the job summary. With `fail-on-breaking: 'true'`, a breaking change still fails the job when no Check Run could be posted. If a newer commit was pushed while a run worked, that run leaves the comment to the newer one. GitHub errors are retried up to 3 times.

The Action never checks out, installs or runs the PR's code: it fetches the commits into an empty folder and reads files with `git show`. It runs on `pull_request` only, never `pull_request_target`.

**Limitation: PRs from forks.** GitHub gives `pull_request` workflows from forks a read-only token, so no Check Run or comment can be posted. The report still appears in the run's job summary. Using `pull_request_target` to get around this would hand a write token to a run that handles untrusted code, so DiffWatch doesn't.

## Example report

From the fixture suite (`same-file-dependent`): `PriceOptions.currency` was renamed to `currencyCode`. Nothing imports `PriceOptions` directly, but `DisplayOptions extends PriceOptions` in the same file, and *that* is imported:

```
# DiffWatch: same-file-dependent-before (8054ab4) → same-file-dependent (4687f3e)

2 breaking · 0 possibly breaking · 2 non-breaking · 1 file(s) changed

## BREAKING: `src/lib/pricing.ts#DisplayOptions` (interface, modified, indirect via `PriceOptions`)

- before: `{ label: string; currency: string; decimals?: number }`
- after: `{ label: string; currencyCode: string; decimals?: number }`
- breaking: member `currency` was removed
- breaking: required member `currencyCode: string` was added; callers build this type, so they must now provide it
- API: internal (no entry point in package.json exports it)

### Affected files (1)

- `src/services/checkout.ts` (needs review)
  - via: `src/lib/pricing.ts#DisplayOptions` → `src/services/checkout.ts` (`../lib/pricing`)

### Tests to run (1)

- `test/checkout.test.ts` (needs review, distance 2)
  - via: `src/lib/pricing.ts#DisplayOptions` → `src/services/checkout.ts` (`../lib/pricing`) → `test/checkout.test.ts` (`../src/services/checkout`)
```

## Benchmark

**The final measurements** ([docs/BENCHMARK_RESULTS.md](docs/BENCHMARK_RESULTS.md); methodology committed before each run):

- **Who uses a changed export, final held-out set** (6 open-source repositories, 60 commits, frozen build):
  - precision **0.978** [0.958, 0.989], recall **0.982** [0.964, 0.997], against a `findReferences` oracle.
  - **Only 37.6% of claims could be judged.** The other 2,708 are imports across workspace packages, which the oracle can't resolve without installing anything. If every one of them were wrong, precision would be 0.368.
- **The round before it did not hold up** (precision 0.675). Its misses were fixed, and it is now labelled development data.
- **File-level tools** (madge, dependency-cruiser) on the same commits: precision 0.138, recall 0.652. All their answers are scored.
- **Contract severity:** 300 of 300 correct on **injected single-function edits**. Types, interfaces and classes rest on a smaller hand-labelled set.
- **Risk heuristic:** AUC 0.783 for ranking later-fixed changes (zod, hono), against 0.614 for size alone. A ranking, not a calibrated probability.
- **Known misses:**
  - a value re-exported under a second name through a namespace;
  - subpaths into workspace packages without an `exports` field;
  - declaration merging into global interfaces.

The earlier, smaller rounds below were checked by hand, PR by PR.

**Held-out, before fixes (frozen).** 16 merged PRs DiffWatch had never seen: 8 from [ky](https://github.com/sindresorhus/ky) and 8 from [zod](https://github.com/colinhacks/zod). Every result was checked by hand against the real diff, at `cba394c`, before fixing anything they exposed.

| | ky (8) | zod (8) |
|---|---|---|
| Every real changed export found | 8/8 | 8/8 |
| Right rule for the main change | 8/8 | 8/8 |
| PRs with no false "breaking" | 7/8 | 8/8 |
| PR's own test listed at all | 7/7 | 2/8 |
| PR's own test in the top 5 shown | 2/7 | 2/8 |

The contract engine held up. Test selection did not: zod's tests import zod by its own package name, which DiffWatch couldn't resolve then. It can now (decision #39), and the rerun is in [docs/benchmark.md](docs/benchmark.md).

**Held-out set 2, before fixes (frozen): 8 [Hono](https://github.com/honojs/hono) PRs**, pre-registered before running, at `68aec8a`. All 8 changed exports were found with the right rule, with no false "breaking". The PR's own test was listed in 7/7 PRs and in the top 5 in 6/7. The **public/internal label was right in only 3/8**, because Hono publishes `./utils/*` patterns and import-then-export barrels, which DiffWatch didn't follow then. Both are now supported, each with a fixture. Rerun on the same 8 PRs (now a dev-set result, since the fixes came from them), the label is right in **8/8**, and the PR's own test ranks 1st in 7/7.

**Packaging corpus: 26 popular TypeScript libraries, no hand-checking.** `diffwatch surface` was run on each one to check that every subpath a package publishes maps to a source file. Before fixes: 9/26 libraries fully mapped. After fixes for the conventions it found (`.mjs`/`.cjs` output, bundler format names, Preconstruct, hand-written `.d.ts`, shim package.json files, …): **23/26**, with every changed mapping checked by hand. The other 3 publish files that no guess from package.json can trace (generated or renamed entries); `.diffwatch.yml` covers those. Tables and the remaining failures: [docs/benchmark.md](docs/benchmark.md#packaging-corpus-public-surface-resolution-on-26-libraries-decision-48).

**Development set.** 8 other merged ky PRs, also checked by hand. This is a **development set** (the problems it exposed were fixed against it), so treat it as a progress report, not an accuracy claim. Full write-up: [docs/benchmark.md](docs/benchmark.md).

| | First run | Now |
|---|---|---|
| Main change found | 7 / 8 | 8 / 8 |
| Right rule for the main change | 6 / 8 | 8 / 8 |
| PRs with no false "breaking" | 7 / 8 | 8 / 8 |
| Source PRs where any test was suggested | 0 / 6 | 6 / 6 |
| PRs with an incomplete consumer list | 3 / 8 | 0 / 8 |

About 0.5–1.1 s per PR.

## What it deliberately does not do

- **It never runs your code.** No `npm install`, no build, no tests, no config files executed — it only reads files from git. Test-runner configs are parsed as text.
- **No network, no LLM in the analysis.** Same input, same output. Only the GitHub Action's last step talks to the network, to post the comment and Check Run.
- **It doesn't guess past what it can see.** Dynamic `import()`/`require()` with computed paths, non-JS files (CSS, JSON, `.env`) and edits inside `declare global` / `declare module` blocks are listed as *untraced*; changes to `package.json`, lockfiles and `tsconfig*.json` are listed as *global impact*.
- **It is not a type checker or a test runner.** It tells you where to look and what to run.

## Status

No new release yet: `v0.1.1` (CLI and Action) is the latest. The next one, proposed as `v0.2.0`, waits for a personal study checkpoint and an explicit approval ([docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md)). The state of each part, with its evidence, is in [docs/FINAL_COMPLETION_REPORT.md](docs/FINAL_COMPLETION_REPORT.md).

- **CLI and contract engine:** complete; 615 tests, all passing in CI on Node 24; on Node 20 the CLI and Action tests pass and the 26 App tests that need Node 22's SQLite are skipped.
- **GitHub Action:** released (`v0.1.1`, `@v0`); tested from a separate private repository. Fork pull requests are not yet tested on GitHub.
- **GitHub App:** self-hosted. **Tested locally against a simulated GitHub; not yet registered or run against real GitHub traffic.** See [docs/APP.md](docs/APP.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- **Website:** https://tusharrr5.github.io/diffwatch/, built from recorded reports (`site/`) and published with GitHub Pages.
- **Security:** an independent review's high and medium findings are fixed; residual risks are in [docs/SECURITY_REVIEW_FINAL.md](docs/SECURITY_REVIEW_FINAL.md).
- **Not on npm.**

Known limitations: root `tsconfig.json` only (`extends` not followed), plus the benchmark's known misses above.

## Roadmap

1. ✅ CLI: contract changes, consumers, tests, variance-aware severity
2. ✅ Finish the CLI: test ranking, public/internal labels, packaging corpus, `diffwatch surface` + `.diffwatch.yml`
3. ✅ GitHub Action (released); ✅ GitHub App, built and tested locally (not yet run on real GitHub)
4. ✅ Benchmark: three registered held-out rounds, file-level baselines, mutation testing. `vitest related` was not run: it loads the target's config
5. ✅ Risk heuristic, measured against a size-only baseline
6. ✅ Website and gallery of recorded reports (https://tusharrr5.github.io/diffwatch/)
7. ✅ Optional, off-by-default AI rewording of the findings, public repositories only

Next: running the App against real GitHub, then user testing. No new features are planned before that.

## License

[MIT](LICENSE) © Tushar Bhojwani
