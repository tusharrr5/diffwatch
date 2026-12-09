# Product description

## One line

DiffWatch tells you what a TypeScript pull request could break: which exported contracts changed, which files depend on them, and which tests to run, with the import path as evidence for every claim.

## Short description (about 100 words)

A one-line change to an exported function or type can break code several files away, and review rarely sees that far. DiffWatch compares two git commits of a JavaScript/TypeScript repository and reports:
- each changed export's contract (parameters, return type, object shape), classified as breaking, possibly breaking or non-breaking with the type checker;
- every file that imports it, through barrel files, path aliases and workspace packages;
- the tests that reach it, nearest first.

It never runs the analyzed code, and the same input gives the same report. It runs as a CLI, a GitHub Action, or a self-hosted GitHub App.

## What it is, and is not

- **Is:** a deterministic static analysis built on the TypeScript compiler API (`ts-morph`), with every finding traceable to a dependency path.
- **Is not:**
  - a type checker or a test runner;
  - an AI code reviewer. An optional, off-by-default layer may reword the findings in plain language, for public repositories only; it cannot add findings.

## GitHub repository description (under 350 characters)

> Reports what a TypeScript pull request could break: changed exported contracts, the files and tests that depend on them, and the import path as evidence. CLI, GitHub Action and self-hosted GitHub App. Never runs your code; deterministic.

## Suggested repository topics

`typescript`, `javascript`, `static-analysis`, `code-review`, `pull-requests`, `github-actions`, `github-app`, `breaking-changes`, `api-compatibility`, `dependency-graph`, `test-selection`, `ts-morph`, `developer-tools`

## Portfolio description

**DiffWatch: change-impact analysis for TypeScript pull requests.** Personal project, 2026. https://diffwatch.tusharbhojwani.tech. TypeScript, Node.js, TypeScript compiler API (`ts-morph`), SQLite, GitHub REST API, Vitest.

- **What it does:** DiffWatch reads two commits of a repository and reports which exported contracts changed, who imports them and which tests reach them, each with the dependency path that proves it.
- **How it ships:**
  - a CLI and a released GitHub Action (`v0.1.1`);
  - a self-hosted GitHub App: webhooks, a SQLite job queue, snapshots read through the REST API, each analysis in a resource-limited child process;
  - a static website with recorded example reports: https://diffwatch.tusharbhojwani.tech.
- **How it was evaluated:**
  - methodology registered before every benchmark run;
  - on the final held-out set of six open-source repositories (60 commits), the consumer list had precision 0.978 and recall 0.982 on the 37.6% of claims an independent oracle could judge;
  - a file-level baseline (madge, dependency-cruiser) on the same commits had precision 0.138 and recall 0.652. All of its answers were scored, whereas DiffWatch's unjudged claims were left out.
- **How it was hardened:**
  - an independent security review found 3 high and 4 medium issues, all fixed with regression tests (hostile file names, crash recovery, duplicate Check Runs, unbounded downloads);
  - 615 automated tests, all passing in CI on Node 24; on Node 20, 589 pass and the 26 App tests that need Node 22's built-in SQLite are skipped.
- **Limits stated in the project:**
  - cross-package claims are not independently verified;
  - the risk heuristic is a ranking, not a probability;
  - the App has not yet run against real GitHub traffic.

## Sources

`README.md`, `docs/BENCHMARK_RESULTS.md` (heldout3, Q2, Q3b, Q6), `docs/SECURITY_REVIEW_FINAL.md`, `docs/FINAL_COMPLETION_REPORT.md`.
