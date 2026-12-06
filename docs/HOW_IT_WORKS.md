# How DiffWatch works

A guide for learning the codebase: concepts first, code second. For the full list of design choices and why each was made, see [decisions.md](decisions.md). For the file-by-file table, see [architecture.md](architecture.md).

## The one-sentence version

DiffWatch reads two versions of a repo from git, finds the exported things whose *contract* changed, asks the TypeScript type checker how badly, then walks an import graph to list who depends on each one and which tests reach it, with the import path as proof.

## The journey of one pull request

Follow PR #1 on this repo: `reportTitle(report: Report)` became `reportTitle(summary: Report['summary'])`.

### Part A: getting the code (GitHub Action only)

1. **The workflow starts.** A `pull_request` event runs `.github/workflows/diffwatch.yml`, which has one step: `uses: tusharrr5/diffwatch@v0` (this repo uses `@main`). GitHub downloads DiffWatch itself at that tag, not the PR's code.
2. **Refuse the wrong event.** `action.yml`, step "Check the event", stops on anything but `pull_request`. `pull_request_target` would hand out a write token, so it is refused on purpose (decision #51).
3. **Build DiffWatch.** `action.yml` runs `pnpm install --ignore-scripts` and `pnpm build` inside the action's own folder.
4. **Fetch, don't check out.** `action.yml`, step "Fetch the PR's commits", runs `git init` in an empty folder and `git fetch`es the base and head commits. There is no working tree, so nothing from the PR can run.
5. **Pick the base.** Still in `action.yml`, `git merge-base` finds where the PR branched off. That is the same comparison GitHub's "Files changed" tab shows.
6. **Hand over.** `src/action/main.ts` → `readInputs()` reads the PR number and whether it comes from a fork, from the event file GitHub writes. Then `main()` calls `analyze()`.

From here on, the CLI (`src/cli.ts`) and the Action run exactly the same code.

### Part B: the analysis (`src/analyze.ts` → `analyze()`)

7. **Resolve the refs.** `src/git/readAtRef.ts` → `resolveCommit()` turns `main` or a SHA into a full commit SHA.
8. **Decide which files are tests.** `src/repo/testFiles.ts` → `loadTestMatcher()` combines path rules (`*.test.ts`, `test/` folders) with your vitest, jest or ava config, read as text and never run.
9. **Stage 1, Diff.** `src/git/diff.ts` → `diffCommits()` asks git which files changed and which line ranges. `src/git/categorize.ts` → `categorize()` sorts each file into source, test, docs, global (`package.json`, lockfiles, `tsconfig*.json`) or untraced (CSS, JSON, …).
10. **Load both versions.** `src/repo/snapshot.ts` → `loadSnapshot()` reads every code file at base and at head with `git show` and builds two in-memory TypeScript projects (ts-morph). Nothing touches the disk.
11. **What is published?** `src/repo/entryPoints.ts` → `loadPackages()` reads each `package.json` (`exports`, `main`, `types`) and guesses which source file each published path comes from (`dist/index.js` → `src/index.ts`). `.diffwatch.yml` can replace the guess.
12. **Build the import graph once.** `src/graph/buildGraph.ts` → `buildGraph()` walks every file at base and records each `import` and `export … from` as an edge. Imports go through `src/graph/resolve.ts`, which handles relative paths, tsconfig aliases and package names.
13. **Which way does data flow?** `src/contracts/polarity.ts` → `computePolarity()` decides, for each exported type, whether outside code passes it *in* (a parameter), reads it *out* (a return value), or both.
14. **Stage 2, Symbols.** For each changed source file, `src/symbols/changedExports.ts` → `findTouchedExports()` maps changed lines to the exports that contain them. In PR #1 that is `reportTitle`, plus `checkRunRequest`, whose body changed because it calls `reportTitle` differently. An export that only *uses* a changed private helper or a changed same-file export is caught too, as *indirect*.
15. **Stage 3, Contracts.** `src/contracts/compare.ts` → `compareContracts()` takes each touched export's signature at base and at head (`src/contracts/signature.ts` → `signatureOf()`) and compares them rule by rule. For `reportTitle`, the parameter type changed from `Report` to the summary type. `src/contracts/variance.ts` → `relate()` and `varianceVerdict()` decide how bad that is (Key idea 2).
16. **Public or internal?** `src/analyze.ts` → `visibilityOf()` checks whether a published entry point re-exports the name. `reportTitle` isn't reachable from anything this repo publishes, so it's internal.
17. **Stage 4, Consumers.** `src/analyze.ts` → `buildFinding()` calls `src/graph/consumers.ts` → `findDirectImporters()`, which follows the graph backwards from the export, by *name*, through barrel files. Each file found becomes a consumer with its path. `src/impact/status.ts` → `consumerStatus()` marks it "updated in this PR" if the PR changed the lines where it uses the export.
18. **Stage 5, Tests.** `src/impact/tests.ts` → `findTests()` keeps walking from the consumers until it reaches test files, counting the hops (distance). `src/impact/nameMatch.ts` adds ranking hints: the test sits next to the file, or its name matches.
19. **Tidy up.**
    - `src/impact/callersUpdated.ts` → `allCallersUpdated()` marks internal breaks whose every caller was updated in the PR.
    - `isCovered()` hides cascades that add nothing new.
    - `src/report/sort.ts` → `sortReport()` puts every list in a fixed order, so the same input always gives the same bytes.

### Part C: the output

20. **Stage 6, Report.** `src/report/text.ts` → `formatText()` writes Markdown. `src/report/json.ts` → `formatJson()` writes `--json`. The CLI prints one of them and stops here.
21. **Job summary.** `src/action/main.ts` appends the text to the run's job summary. This works even for fork PRs, whose token can't post anything.
22. **Feedback links.** `src/action/feedback.ts` → `withFeedbackLinks()` puts a "Not useful?" link under each finding heading.
23. **Check Run and comment.** `src/action/publish.ts` → `publish()` decides:
    - the Check Run conclusion (`conclusionFor()`);
    - the title (`reportTitle()`);
    - whether a comment of ours already exists (`findOwnComment()`, which looks for the hidden marker).

    `src/action/github.ts` → `gitHubApi()` then makes the actual REST calls with `fetch`: create the Check Run, then create or update the comment.

## Map of `src/`

| Folder | Responsible for | Talks to |
|---|---|---|
| `git/` | Running read-only git commands: diff, list files, read file contents at a commit, classify a path | the analyzed repo, through `git` |
| `repo/` | Turning one commit into something analyzable: the in-memory TypeScript project, which files are tests, what each package publishes, `.diffwatch.yml` | `git/` |
| `symbols/` | Stage 2: which declarations exist in a file, which exports the changed lines touch, comparing code while ignoring comments | ts-morph syntax trees |
| `contracts/` | Stage 3: the public shape of an export, comparing two shapes, which way data flows, and the severity rules | the TypeScript type checker |
| `graph/` | Stage 4: the import/export graph, resolving import strings, walking it backwards to consumers | `repo/` |
| `impact/` | Stage 5 and the per-finding judgements: tests reached, test ranking hints, "updated in this PR", "all callers updated" | `graph/` |
| `report/` | Stage 6: sorting, text, JSON, and the `surface` text | nothing; pure functions |
| `action/` | The GitHub Action wrapper: reading the event, feedback links, the Check Run and comment, REST calls | the GitHub API (the only network use) |
| top level | `analyze.ts` (the conductor of the whole pipeline), `surface.ts` (the `surface` command), `cli.ts` (the command line), `types.ts` (every shared data shape) | everything above |

## The key ideas

### 1. A "contract" is what outside code can rely on, not the code itself

An export's contract is its *signature*: parameter names, types and optionality; the return type; an object's members. Its body is not part of it. DiffWatch compares the contract at base and head (`signatureOf`). A body-only change is reported as `body-only`, non-breaking. A changed parameter type is a contract change. Everything else follows from that line between "what callers see" and "what the function does".

### 2. Severity depends on which way data flows (variance)

Making a type *wider* (`number` → `number | string`) is safe where callers pass it **in**: everything they passed before still fits. The same change breaks code that reads it **out**, because readers now get a string they don't handle. Narrowing is the mirror image. So DiffWatch needs two facts:
- **How** the type changed (`relate()`): widened, narrowed, equivalent or unrelated. The type checker answers with assignability, in both directions.
- **Where** the type is used (`computePolarity()`): in, out, or both.

The table in `varianceVerdict()` combines them into breaking, possibly-breaking or non-breaking.

### 3. One graph, walked backwards by name

Asking the type checker "who uses this?" for every export is too slow on big repos. DiffWatch builds the import graph once (`buildGraph`), with each edge recording *which names* it imports. To find consumers it starts at the changed export and walks edges backwards, following the name as barrel files re-export it, even when they rename it. That walk is why every finding has a path: the path is the walk itself.

### 4. Public vs internal, guessed from `package.json`

A breaking change matters most when people outside the repo can import it. DiffWatch reads what each package publishes, maps those published files back to source files (`toSourceFile`, `sourceGuesses`), then asks whether the changed export is reachable from one of them. The mapping is a guess, because DiffWatch never builds. `diffwatch surface` shows the guess, and `.diffwatch.yml` overrides it.

### 5. Never run the analyzed code; be honest about blind spots

Everything is read from git objects. There is no checkout, install, build or test run, and configs are parsed as text. The flip side: anything that can't be seen statically is *listed*, not guessed:
- **untraced:** dynamic imports with computed paths, non-JS files;
- **global impact:** `package.json`, lockfiles, tsconfig files.

The same rule shapes the Action: `pull_request` only, and a fetch instead of a checkout.

### 6. Same input, same output

There are no timestamps, no network, no randomness, and every list is sorted with documented keys (`sortReport`). This is what makes the fixture tests possible: each scripted change in `fixtures/` has an expected JSON report, written *before* the code, that the output must match exactly.

## Suggested reading order

1. `src/types.ts`: the data shapes. Everything else produces or consumes these.
2. `src/analyze.ts`: the conductor. Read `analyze()` top to bottom and treat every call as a black box for now.
3. `src/git/readAtRef.ts`, `src/git/diff.ts`, `src/git/categorize.ts`: stage 1, the easiest part.
4. `src/repo/snapshot.ts`: how two commits become two TypeScript projects in memory.
5. `src/symbols/declarations.ts`, then `src/symbols/changedExports.ts`: stage 2.
6. `src/contracts/signature.ts`, then `src/contracts/compare.ts`: stage 3, without variance.
7. `src/contracts/polarity.ts`, then `src/contracts/variance.ts`: severity. Read decision #30 alongside.
8. `src/graph/resolve.ts`, `src/graph/buildGraph.ts`, `src/graph/consumers.ts`: stage 4.
9. `src/impact/tests.ts`, `src/impact/status.ts`, `src/impact/nameMatch.ts`, `src/impact/callersUpdated.ts`: stage 5 and the judgements.
10. `src/report/sort.ts`, `src/report/text.ts`: the output.
11. `src/repo/entryPoints.ts`: the public/internal guesswork. The longest file, so best read last among the core.
12. `src/cli.ts`, then `action.yml`, `src/action/main.ts`, `src/action/publish.ts`, `src/action/feedback.ts`, `src/action/github.ts`: the two ways in and out.

For each file, run its test (`test/<name>.test.ts`) and read one fixture scenario that exercises it (`fixtures/sample/README.md` lists them).

## Questions to answer once you understand the code

1. Why does DiffWatch build the import graph from the **base** commit rather than the head commit?
2. A PR widens a function's parameter type from `string` to `string | number`. Which severity does DiffWatch give, and which two facts did it need to decide that?
3. Why is changing a type that callers both pass in and read back "possibly-breaking" rather than "breaking" or "non-breaking"?
4. A barrel file does `export { add as sum } from './math'`, and a consumer imports `sum`. How does the consumer walk still find it, and what does the path in the report show?
5. What exactly must a PR change in a consumer file for it to be marked "updated in this PR", and why isn't "the file is in the diff" enough?
6. Why does an internal breaking change with **zero** importing files stay counted as breaking, while one whose single importer was updated does not?
7. How does DiffWatch decide that `./dist/index.mjs` in a `package.json` comes from `src/index.ts`, and what happens when no guess matches?
8. Which parts of the GitHub Action are allowed to use the network, which aren't, and why is the PR's code never checked out?
9. When the Action runs a second time on the same PR, how does it find and edit its earlier comment instead of adding a new one?
10. What would break in the test suite if `sortReport` stopped sorting one of the lists, and why does that matter for users?
