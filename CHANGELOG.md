# Changelog

All notable changes. Versions follow [semantic versioning](https://semver.org/); before 1.0, a minor version may change the report format.

## Unreleased

Nothing below is released yet. The next release waits for the study checkpoint and an explicit go-ahead.

### Added
- **GitHub App** (`src/app/`, decision #75): signed webhooks, a SQLite job queue with deduplication, supersession and per-installation limits, installation tokens scoped to one repository, and analysis in a child process with time, heap and memory limits. Locally tested against a fake GitHub; not registered or hosted. See `docs/APP.md`.
- **API snapshots** (decision #74): the App reads a pull request through the REST API into a local git store, verifying every blob and the root tree SHA. Reports equal local git on all 30 fixtures.
- **`--risk`** (decision #76): an explained review-risk level from change size and spread, confirmed reach, untested breaks and file history before the base commit. Shown apart from contract breaks; never "safe".
- **Usage labels:** a file that only passes an export on is listed as `re-exports` (exposure, not use; decision #72). Namespace usage analysis labels each consumer confirmed, may use it, whole module or unknown (decision #65).
- **Blind spots:** CommonJS `module.exports` and `export =` are now reported as not compared (decision #73).
- **Resource limits:** `--timeout`, `--max-memory` and `--max-file-size`. Over a limit, the report is marked incomplete, and the exit code is 3.
- **Benchmarks:** methodology registered before results, three held-out rounds, mutation testing; results in `docs/BENCHMARK_RESULTS.md`, raw output in `bench/results/`.
- **Static site and gallery** built from recorded reports (`site/`, decision #77); not deployed.
- **AI explanations** (decision #78): `--explain` and the Action's `ai-explanations`, off by default, for public repositories only. A language model may reword finding facts (never file contents); a sentence it can't trace to a finding is replaced by the report's own wording.
- **App snapshots in a child process** (decision #79): a deadline, cancellation and the memory limit stop a snapshot even mid-hashing.

### Fixed
- **Namespace walk:** a member alias (`export const e: T = A.x`) is now read where it is declared (decision #70).
- **`import B = require('./a')`:** read as a namespace import (decision #71).
- **`import()` types:** now traced (decision #64).
- **Reports:** every code span built from repository text is escaped.
- **Action:** retries with timeouts. A missing permission is now a warning, not a failure, and a stale run no longer overwrites a newer comment.
- **Security review** (`docs/SECURITY_REVIEW_FINAL.md`), each with a regression test:
  - git could treat a `.ts` file as binary and hide its changes (NUL byte, `-diff` attribute);
  - a file name with a line break could shift contents onto other files; file names were read as pathspecs;
  - App: crash recovery, duplicate Check Runs, dropped redeliveries, unbounded downloads, a snapshot blocking the server, uninstall races, suspended installations re-activated, a re-run cancelling the newest head;
  - Action: workflow-command injection through warning text; the token on git's command line;
  - backticks in usage details and AI text could break out of code spans.

## 0.1.1 (2026-12-07)

- **Fixed:** "Not useful?" links encode parentheses, so a path like `app/(auth)/` can't break them.
- **Docs:** HOW_IT_WORKS.md; the README matches the code.

## 0.1.0 (2026-12-07)

- First release: the CLI, and the GitHub Action with a Check Run and a sticky PR comment. Contract comparison with the TypeScript type checker; one import graph through barrels, path aliases and workspace packages; tests ranked by distance.
