# DiffWatch developer guide

This guide is for learning DiffWatch well enough to change it, defend its design in an interview, and rewrite its core yourself. [HOW_IT_WORKS.md](HOW_IT_WORKS.md) is the short tour. This is the long one: module by module, with the algorithms, the trade-offs, real outputs, questions and exercises.

Every example output below was produced by the code at the commit that added this guide. To reproduce an example, run the command shown next to it. If an output here ever disagrees with what the command prints, the code changed and this guide is out of date: fix the guide.

> **Study checkpoint.** CLAUDE.md makes the exercises in [section 6](#6-exercises) a mandatory checkpoint before any production release. Only Tushar can complete them. They are tracked in [PROGRESS.md](PROGRESS.md), and no one else may mark them done.

## Contents

1. [The problem, in one page](#1-the-problem-in-one-page)
2. [Architecture](#2-architecture)
3. [Module by module](#3-module-by-module)
4. [Walkthrough A: a fixture change, end to end](#4-walkthrough-a-a-fixture-change-end-to-end)
5. [Walkthrough B: a real PR (ky #606)](#5-walkthrough-b-a-real-pr-ky-606)
6. [Exercises](#6-exercises)
7. [Interview questions](#7-interview-questions)
8. [Known limitations](#8-known-limitations)

## 1. The problem, in one page

A pull request changes some lines. Reviewers want to know three things:
1. Did a **contract** change, meaning something other code relies on, like a function's parameters or an interface's members?
2. **Who** relies on it?
3. **Which tests** should run?

Tools that answer at file level ("these files import the changed file") over-report: a file that imports `formatDate` is not affected by a change to `formatPrice` in the same module. Tools that only diff types miss the people affected.

DiffWatch answers at **symbol level**, with **evidence**:
- it compares the exported signature before and after with the TypeScript type checker;
- it then walks the import graph backwards **by name**, through barrel files and aliases;
- each claim carries the path that proves it.

When it can't see something, it says so: `untraced`, `global impact`, or `incomplete`.

The project's hard rules shape every module:
- **Never run the analyzed code.** Files are read from git's object store, so the repo is not checked out, installed or built.
- **Deterministic.** The same commits give the same bytes. Every list has a documented sort order (`src/types.ts`, above `Report`).
- **Honest blind spots.** Every limit of the analysis appears in the report.

## 2. Architecture

```mermaid
flowchart LR
  subgraph input [Input]
    CLI[cli.ts] --> ISO[isolated.ts<br/>worker + limits]
    ACT[action/main.ts] --> ISO
  end
  ISO --> AN[analyze.ts]
  subgraph pipeline [analyze.ts pipeline]
    AN --> D[1 Diff<br/>git/diff.ts]
    D --> S0[Snapshots<br/>repo/snapshot.ts]
    S0 --> PK[Packages<br/>repo/entryPoints.ts]
    PK --> G[Graph<br/>graph/buildGraph.ts]
    S0 --> P[Polarity<br/>contracts/polarity.ts]
    D --> SY[2 Symbols<br/>symbols/changedExports.ts]
    SY --> C[3 Contracts<br/>contracts/compare.ts + variance.ts]
    C --> CO[4 Consumers<br/>graph/consumers.ts]
    G --> CO
    CO --> T[5 Tests<br/>impact/tests.ts]
    T --> R[6 Report<br/>report/sort.ts]
  end
  R --> TXT[report/text.ts] & JS[report/json.ts]
  TXT --> PUB[action/publish.ts<br/>Check Run + comment]
```

Data between stages:

| From → to | Data | Type (`src/types.ts` unless noted) |
|---|---|---|
| git → stage 1 | changed files, line ranges, category | `FileChange[]` |
| git → snapshot | every code file's text at one SHA, in an in-memory TS project | `Snapshot` (`repo/snapshot.ts`) |
| stage 2 → 3 | exports whose lines changed, plus same-file users | `TouchedExport[]` (`symbols/changedExports.ts`) |
| stage 3 → 4 | per export: base/head signature, rule-level changes | `ContractResult[]` (`contracts/compare.ts`) |
| stage 4 → 5 | files importing the export by name, with paths | `Reach[]` (`graph/consumers.ts`) |
| stage 5 → report | test files reached, with distance | `TestReach[]` (`impact/tests.ts`) |
| report | findings, global impact, untraced, incomplete, summary | `Report` |

Two facts hold everywhere:
- **The graph, polarity and public/internal label come from base.** That is where the code that depends on the old contract lives.
- **Type comparisons happen inside one program.** The head program gets a copy of each changed file's base text (`addBaseCopy`), because types from two TypeScript programs can't be compared.

## 3. Module by module

Each module below answers the same eight points: the problem it solves, how it works, its input and output, the key algorithm, the trade-offs, its limits, an example, and which tests cover it. The interview questions for every module are collected in [section 7](#7-interview-questions).

### 3.1 `src/analyze.ts`: the orchestrator

- **Problem:** run the stages in the right order, once each, and build one deterministic report.
- **How:** `analyze()`:
  1. resolves both refs;
  2. decides which files are tests;
  3. diffs;
  4. loads both snapshots (or returns `incompleteReport()` if one is too big);
  5. loads packages and the graph from base;
  6. computes polarity;
  7. then, for each changed source file, runs stages 2–5 (`buildFinding`);
  8. finally tidies up: `callersUpdated`, `isCovered`, `sortReport`.
- **Input / output:** `AnalyzeOptions` (repo, base, head, flags, limits) → `Report`.
- **Algorithm:** the main loop is per changed file, then per touched export. Expensive things are built once: the snapshots, the graph and polarity. The base copies of changed files go into the head program before any type is asked for, so the head program is type-checked once (decision #30).
- **Trade-offs:** one function knows every stage, which makes it long, but each stage knows only its own input and output. That keeps stages unit-testable without git.
- **Limits:** the whole repo is loaded twice (base and head); see section 8.
- **Example:** `node dist/cli.js analyze --repo <fixture> --base base --head interface-field` ([walkthrough A](#4-walkthrough-a-a-fixture-change-end-to-end)).
- **Tests:** `test/analyze.test.ts` checks every fixture tag against `fixtures/expected/<tag>.json`, and that two runs give identical bytes.

### 3.2 `src/git/*`: diff and file access

- **Problem:** know exactly what changed, and read any file at any commit, without a working tree.
- **How:**
  - `diffCommits()` runs `git diff --name-status -z -M` for the file list, then one `git diff -U0` per file for the line ranges.
  - `readFiles()` reads many files through one `git cat-file --batch` process.
  - `categorize()` sorts each path into source, test, docs, global or untraced.
- **Input / output:** repo, base SHA, head SHA → `FileChange[]`; repo, SHA, paths → `Map<path, text>`.
- **Algorithm:** `parseHunkHeader()` reads `@@ -a,b +c,d @@`. A missing count means 1; a count of 0 means that side has no lines, so it gets no range.
- **Trade-offs:** `-U0` gives exact ranges but loses context. Stage 2 doesn't need context, because it maps lines to declaration spans.
- **Limits:** a rename is detected by git's similarity score (`-M`, 50%), so a heavily edited move shows up as a delete plus an add.
- **Security:** `execFileSync` takes an argument array, never a shell. Refs go through `rev-parse --verify --end-of-options`, and paths go after `--` or on stdin.
- **Tests:** `test/git.test.ts`.

### 3.3 `src/repo/snapshot.ts`: one commit as a TypeScript project

- **Problem:** give the type checker every code file at one commit, in memory.
- **How:** list files with sizes (`ls-tree -l`), apply the size limits, read them all, and create a ts-morph `Project` on an in-memory file system under `/repo`. The root `tsconfig.json`'s `compilerOptions` are used so path aliases resolve; `extends` is not followed.
- **Input / output:** repo, SHA, limits → `Snapshot { sha, project, codeFiles, skipped }`.
- **Trade-offs:** the whole repo is parsed, not just the changed files, because consumers and types can live anywhere.
- **Limits:** `extends` chains in tsconfig are not followed. Files over `maxFileBytes` are skipped, and the report says so (decision #61).
- **Tests:** `test/limits.test.ts`, plus indirectly every fixture test.

### 3.4 `src/symbols/*`: stage 2, lines → exports

- **Problem:** which exported declarations could a set of changed lines affect?
- **How:**
  - `fileDeclarations()` lists the top-level declarations with their line spans, split into exports and private helpers.
  - `findTouchedExports()` intersects those spans with the changed ranges, at base and at head.
  - It then adds exports that use a touched private helper or a touched same-file export (`helpersUsedBy`, `exportsUsedBy`, `usersOf`). These are marked *indirect*.
- **Input / output:** `FileChange`, base `SourceFile`, head `SourceFile` → `TouchedExport[]`.
- **Algorithm:** `usersOf()` is a fixpoint: it starts from the touched names and repeatedly adds any declaration that uses one, until nothing new is added. `isInTypePosition()` separates "uses it as a type" from "calls it", which decides whether a use is only a mention (decision #35).
- **Trade-offs:** spans are line-based. A comment-only change inside a function touches it, and stage 3 then finds an identical signature and says "body-only".
- **Limits:** a declaration merged across files (module augmentation) is reported as untraced (`augmentations.ts`).
- **Tests:** `test/symbols.test.ts`, `test/augmentations.test.ts`.

### 3.5 `src/contracts/*`: stage 3, did the contract change, and how badly?

- **Problem:** compare an export's public shape before and after, and classify the change.
- **How:**
  - `signatureOf()` reads the checker's view of each export: a function (parameters and return type, from the call signature even for an arrow function in a `const`), an object (members), or a value.
  - `compareContracts()` applies the rules: `param-removed`, `param-added-required`, `return-type-changed`, `member-added-required`, `export-renamed`, and so on.
  - Each rule has a default severity. For type rules, the severity comes from **variance** instead.
- **Variance (decision #30):**
  - `relate(before, after)` asks the checker for assignability both ways: equivalent, widened (old fits new), narrowed (new fits old) or unrelated.
  - `computePolarity()` walks the written type annotations of exported values once. A type in parameter position flows **in**, one in return position flows **out**, and a callback parameter flips the direction (`flip`).
  - `varianceVerdict()` combines the two:

    | change \ position | in (callers pass it) | out (callers read it) | both |
    |---|---|---|---|
    | widened | non-breaking | breaking | possibly-breaking |
    | narrowed | breaking | non-breaking | possibly-breaking |
    | equivalent | non-breaking | non-breaking | non-breaking |
    | unrelated | breaking | breaking | breaking |

- **Input / output:** `TouchedExport[]` plus a `VarianceContext` → `ContractResult[]` (rules, severities, human-readable details).
- **Trade-offs:** an unknown position (a type nobody in the repo uses in a signature) keeps the rule's default, often `possibly-breaking`. It's better to say "maybe" than to guess.
- **Limits:** overloads are compared as printed text (`overloadSignature`). Generic constraints are compared through their printed form.
- **Example:** ky #606, `NormalizedOptions`: `member prefixUrl was removed` plus `required member prefix: string was added` gives **breaking** ([walkthrough B](#5-walkthrough-b-a-real-pr-ky-606)).
- **Tests:** `test/contracts.test.ts`, `test/variance.test.ts`.

### 3.6 `src/repo/entryPoints.ts`: public or internal?

- **Problem:** a breaking change to an export that users import from the package is worse than one to an internal helper. Which source files does each package publish?
- **How:**
  - `packageFrom()` reads `exports`, `main`, `types`, `typings` and `preconstruct`.
  - Each target names build output (`./dist/index.js`). `sourceGuesses()` lists candidate source files, most literal first:
    1. the path itself;
    2. under `src/` or `source/` with folders kept;
    3. with build folders dropped;
    4. with format words (`.esm`, `.cjs`) removed;
    5. `x.js` coming from `x/index.ts`.

    The first one that exists wins.
  - Targets starting with `../` are rebased onto the folder they point into.
  - `.diffwatch.yml` can replace all of this (decision #47).
  - An export that isn't re-exported can still be public *through the types of* one that is: if a public `Options` is built from `KyOptions`, users depend on both (`publicThrough`; see walkthrough B).
- **Algorithm:** ordered guessing with a strict rule that only build folders are dropped (decision #58). A wrong mapping makes DiffWatch confidently wrong, so a missing mapping is preferred.
- **Trade-offs:** guessing the build backwards instead of reading the bundler config. Reading the config would mean evaluating code, which is forbidden.
- **Limits:** generated or renamed entries (vite `./internal`, valibot i18n). `diffwatch surface` shows the guesses so a person can check them.
- **Evidence:** the corpus maps 23 of 26 libraries fully, and every changed mapping was checked by hand (docs/benchmark.md).
- **Tests:** `test/entryPoints.test.ts` (cases T–Z3), `test/surface.test.ts`.

### 3.7 `src/graph/*`: stage 4, who uses it?

- **Problem:** find every file that imports one changed export, through barrels (`index.ts` re-exports), path aliases and package names, with a path as evidence.
- **How:**
  - `buildGraph()` makes one pass over every base file and records edges (import, re-export, dynamic import with a literal path) keyed by the imported file: `importersOf`.
  - `resolve.ts` uses TypeScript's own module resolver, so aliases behave like the repo's compiler. It falls back to package `exports` for imports by package name.
  - `findDirectImporters()` runs a breadth-first search *backwards* from the export, tracking **the name** across each edge (`nameThroughEdge`): `export { a as b }` renames, and `export *` passes everything.
- **Algorithm:** BFS over (file, name) states with a best-path map. A state is revisited only when a strictly better path is found (`isBetterPath`), so cycles terminate and the shortest path wins. Edges are sorted, so ties break the same way every run.
- **Trade-offs:** symbol-level for the first hop, then file-level for tests (decision #6). Beyond the first hop, *which* name a file uses no longer decides whether its tests are affected.
- **Limits:** dynamic `import(x)` with a non-literal path is reported as untraced, with its fixed prefix when one exists. CommonJS `module.exports = …` patterns are only partly understood.
- **Tests:** `test/graph.test.ts`.

### 3.8 `src/impact/*`: stage 5, tests and status

- **Problem:** which tests should run, nearest first? And has each consumer already been updated in this PR?
- **How:**
  - `findTests()` continues the BFS from the direct importers until it reaches test files, counting hops (`distance`).
  - Ranking adds hints: the test imports the changed name (`importsChangedName`), sits next to the file (`isColocated`), or has a matching name (`nameMatch`, e.g. `intersection.test.ts` and `$ZodIntersection`).
  - `consumerStatus()` says "updated in this PR" only if the PR changed the lines where the consumer uses the export.
  - `allCallersUpdated()` marks internal breaks whose every caller was updated (decision #52).
- **Trade-offs:** distance is a proxy for relevance. The text report shows the top 5 tests and `--json` lists all of them.
- **Limits:** tests that reach code through a test runner's globals or setup files, rather than through imports, are not found.
- **Tests:** `test/impact.test.ts`, `test/nameMatch.test.ts`, `test/testFiles.test.ts`, `test/callersUpdated.test.ts`.

### 3.9 `src/report/*`: output

- **Problem:** the same report for people (Markdown that also reads well in a terminal) and for machines (JSON), byte-identical across runs.
- **How:**
  - `sortReport()` puts every list in its documented order.
  - `formatText()` writes the Markdown.
  - `code()` (`markdown.ts`) wraps every piece of repo text in a code span that can't be closed early (decision #57).
  - An `incomplete` report opens with an "INCOMPLETE ANALYSIS" section (decision #61).
- **Tests:** `test/markdown.test.ts`, plus the text assertions in `test/analyze.test.ts`.

### 3.10 `src/action/*`, `src/isolated.ts`, `src/limits.ts`: running for real

- **Problem:** run on GitHub safely, and survive huge repos and an unreliable network.
- **How:**
  - **Fetching:** `action.yml` fetches the two commits into an empty folder; there is no checkout.
  - **Analysis:** `main.ts` calls `analyzeIsolated()`. That runs the analysis in a worker thread with a heap cap and a timer, so a runaway analysis becomes an `incomplete` report instead of a hung job.
  - **Publishing:** `publish.ts` posts one Check Run, and creates or updates one comment unless a newer commit exists. A missing permission becomes a warning (decision #56).
  - **Network:** `github.ts` sets a 30 s timeout per request and makes up to 3 attempts, following `retry-after`.
- **Tests:** `test/action.test.ts` (GitHub faked), `test/limits.test.ts` (real workers from `dist/`). Real-GitHub checks are in [MANUAL_TESTS.md](MANUAL_TESTS.md).

## 4. Walkthrough A: a fixture change, end to end

The fixture tag `interface-field` adds a required member to an interface. Build the fixture and run DiffWatch:

```bash
fixtures/build-fixture.sh /tmp/fx && pnpm build && node dist/cli.js analyze --repo /tmp/fx --base base --head interface-field
```

The output, trimmed to the finding:

```text
1 breaking · 0 possibly breaking · 0 non-breaking · 1 file(s) changed

## BREAKING: `src/lib/format.ts#User` (interface, modified)

- before: `{ id: string; name: string }`
- after: `{ id: string; name: string; email: string }`
- breaking: required member `email: string` was added; callers build this type, so they must now provide it
- API: internal (no entry point in package.json exports it)

### Affected files (1)

- `src/services/profile.ts` (needs review)
  - via: `src/lib/format.ts#User` → [barrel] `src/lib/index.ts` (`./format`) → `src/services/profile.ts` (`../lib`)

### Tests to run (2)

- `test/format.test.ts` (needs review, imports it, name matches `format`, distance 1)
- `test/profile.test.ts` (needs review, distance 2)
```

What each stage did:

1. **Diff:** one file, `src/lib/format.ts`, with the new line's range.
2. **Symbols:** that range falls inside `interface User`, so `User` is touched.
3. **Contracts:**
   - The members were compared: `email` is new and required, so the rule is `member-added-required`.
   - Polarity: in the base fixture, `User` appears in a parameter position, so it flows **in**. Callers build `User` values.
   - The variance table gives in + required member added → **breaking**, with the reason "callers build this type".
4. **Public or internal:** the base `package.json` names no entry point that re-exports `User`, so it's internal.
5. **Consumers:** the BFS starts at `(format.ts, User)`.
   - The barrel `src/lib/index.ts` re-exports it, so the walk continues as `(index.ts, User)`.
   - `src/services/profile.ts` imports `User` from `../lib`. That is a use, recorded with the full path.
6. **Tests:**
   - `test/format.test.ts` imports `User` through the barrel, so it's at distance 1 and ranks first ("imports it", and its name matches `format`).
   - `test/profile.test.ts` reaches it through `profile.ts`, at distance 2.

The expected report for this tag, `fixtures/expected/interface-field.json`, was written before the code that produces it. `test/analyze.test.ts` checks that the two are identical.

## 5. Walkthrough B: a real PR (ky #606)

[sindresorhus/ky#606](https://github.com/sindresorhus/ky/pull/606), merged as commit `1f2ad7f`, added a `baseUrl` option and renamed `prefixUrl` to `prefix`. This is a deliberate breaking change to a public API.

```bash
git clone --no-checkout https://github.com/sindresorhus/ky.git /tmp/ky
pnpm build && node dist/cli.js analyze --repo /tmp/ky --base 1f2ad7f~1 --head 1f2ad7f
```

The summary is `5 breaking · 0 possibly breaking · 2 non-breaking · 12 file(s) changed`. The findings, from `--json`:

| Severity | Export | API | What changed | Consumers | Tests |
|---|---|---|---|---|---|
| breaking | `source/types/options.ts#Options` | public | member `prefixUrl` removed; optional `baseUrl`, `prefix` added | 5 | 14 |
| breaking | `source/types/options.ts#NormalizedOptions` | public | member `prefixUrl` removed; **required** `prefix: string` added | 4 | 14 |
| breaking | `source/types/options.ts#KyOptions` | public | member `prefixUrl` removed; optional `baseUrl`, `prefix` added | 0 | 0 |
| breaking | `source/types/options.ts#InternalOptions` | internal | type changed (`prefixUrl` → `prefix` inside an intersection) | 2 | 14 |
| breaking | `source/types/options.ts#KyOptionsRegistry` | internal | type changed (the registry's keys) | 1 | 14 |
| non-breaking | `source/core/Ky.ts#Ky` | internal | only the body changed | 1 | 14 |
| non-breaking | `source/core/constants.ts#kyOptionKeys` | internal | only the body changed | 1 | 14 |

How to read it:
- **Breaking members:** a removed member always breaks, whichever way data flows: code that reads `options.prefixUrl` and code that passes `{prefixUrl}` both stop compiling. The new required `prefix` in `NormalizedOptions` adds a second reason.
- **Public vs internal:** ky's `package.json` exports `./distribution/index.js`. `sourceGuesses` maps it to `source/index.ts`, which re-exports `Options` and `NormalizedOptions` by name, so those are public. `KyOptions` is **not** re-exported. It is public *through the types of* `Options`, which is built from it, so a user who writes an `Options` object is writing a `KyOptions`. The report says "public, through the types of `Options`" (the `publicThrough` field). `InternalOptions` is neither re-exported nor part of a public type, so it's internal.
- **No consumers for `KyOptions`:** nothing in the repo imports it, so there is no evidence path to show. Being public, it still matters to users outside the repo.
- **14 tests for the class `Ky`:** every test imports `source/index.ts`, which imports `Ky`. That is the file-level second hop (decision #6). The text report shows the 5 nearest, with "+9 more".

For practice, before reading the code, say why `Ky` is non-breaking. Its signature `{ request: Request }` is identical at base and head; only its method bodies changed.

## 6. Exercises

These are for Tushar to do without Claude writing the answer. Each one has a check you can run yourself. Record each one in [PROGRESS.md](PROGRESS.md) when done.

Do every rewrite on a branch: `git switch -c study/<name>`. Delete the function body and write it again from the description, without looking at the old version (`git stash` is fine). The exercise passes when the named tests pass.

| # | Rewrite | From the description in | Passes when |
|---|---|---|---|
| E1 | `parseHunkHeader()` in `src/git/diff.ts` | §3.2 | `npx vitest run test/git.test.ts` |
| E2 | `relate()` and `varianceVerdict()` in `src/contracts/variance.ts` | §3.5 and its table | `npx vitest run test/variance.test.ts test/contracts.test.ts` |
| E3 | `findDirectImporters()` in `src/graph/consumers.ts` | §3.7 (BFS over (file, name), best path, cycles) | `npx vitest run test/graph.test.ts test/analyze.test.ts` |
| E4 | `findTests()` in `src/impact/tests.ts` | §3.8 | `npx vitest run test/impact.test.ts test/analyze.test.ts` |
| E5 | `sourceGuesses()` in `src/repo/entryPoints.ts` | §3.6 and decisions #34, #49, #58 | `npx vitest run test/entryPoints.test.ts`, then `node scripts/corpus.mjs`, with no mapping lost |
| E6 | `code()` in `src/report/markdown.ts` | decision #57 | `npx vitest run test/markdown.test.ts` |

Explain-back questions. Answer them out loud, or in writing in `docs/learning-log.md`:
- **X1.** Walk through Walkthrough A without looking. Which stage produced each line of the output?
- **X2.** Why is the graph built from base and not head? Give a PR where using head would hide a consumer.
- **X3.** Why does `relate()` need both programs' types in one program, and what does `addBaseCopy()` do to make that true?
- **X4.** Why does a dropped non-build folder lead to a wrong mapping (decision #58)? Construct a `package.json` that would break the old rule.

## 7. Interview questions

These are the kind of questions a reviewer or interviewer asks. Good answers cite the code.

1. Why symbol-level and not file-level impact? What does it cost?
2. How do you compare two versions of a type when TypeScript can't compare types from two programs?
3. Explain covariance and contravariance using `varianceVerdict()`'s table. Why is "both" `possibly-breaking`?
4. How does the BFS in `findDirectImporters()` terminate on a re-export cycle, and why is its output deterministic?
5. What is a barrel file, and why must the walk track names, not just files?
6. How do you find a package's public API without building it? What can go wrong, and how did you measure it?
7. How do you analyze untrusted code safely in CI? Name three things the Action does, or refuses to do, for safety.
8. What does the report do when it can't see something? Name each kind of blind spot.
9. How do you enforce a time and memory limit on code you can't interrupt (the TypeScript checker)?
10. How would you test a GitHub integration without calling GitHub? What can't such tests prove?
11. Your benchmark says 23 of 26 libraries are mapped. Why isn't that a precision number?
12. Why is the config read from the base commit, not the PR's head?

## 8. Known limitations

These are stated plainly so nobody, including the tool's users, over-trusts it:

- **TypeScript and JavaScript only.**
- **Runtime behaviour is not analyzed.** A change that keeps the signature but changes what the function does is "body-only, non-breaking". DiffWatch reports contract changes, not bugs.
- **Dynamic imports** with non-literal paths, **non-JS files** (CSS, JSON, `.env`), and **module augmentation** are reported as untraced, not followed.
- **Entry-point mapping** is a guess from build output back to source. It can't trace generated or renamed entries (3 of 26 corpus libraries); `.diffwatch.yml` fixes those.
- **tsconfig `extends`** is not followed, so aliases defined only in a base config aren't resolved.
- **Tests reached without imports** (runner globals, setup files) are not found.
- **Big repos:** both snapshots are loaded fully. Above the limits (decision #61) the report is marked incomplete. Effect, the largest repo measured, needs about 4 GB.
- **Precision and recall** have been measured by hand on 32 PRs (ky, zod, Hono), not on a large labeled set. That's Phase 3.
