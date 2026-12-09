# Contributing to DiffWatch

Thanks for looking. DiffWatch is a student project in active development; issues and small pull requests are welcome.

## Ground rules

- **Never run the analyzed repository's code.** DiffWatch reads files through git only. No change may install, build or execute anything from the repository under analysis.
- **Deterministic.** The same input must give the same output: no network calls and no randomness in the analysis.
- **Evidence, not guesses.** Every finding carries the dependency path that connects it. If something can't be traced, it is reported as a blind spot, not dropped.
- **Expected reports are written before code.** The JSON files under `fixtures/expected/` and `fixtures/expected-surface/` define the right answer. Don't edit one to make a failing test pass. If you think one is wrong, explain why in the pull request.

## Setup

Node 20+ and pnpm. The GitHub App needs Node 22.13+.

```bash
pnpm install
```

```bash
pnpm typecheck && pnpm test
```

## Pull requests

- One change per pull request, with a test that fails without it.
- Explain non-obvious design choices in `docs/decisions.md` (Decision / Why / Revisit if).
- A new dependency needs a reason in the pull request.
- Benchmark numbers in `docs/BENCHMARK_RESULTS.md` come only from the scripts in `bench/`, with their raw output committed. Held-out results are never re-scored and presented as new evidence.

## Reporting a wrong finding

Use the "Not useful?" link under a finding, or open an issue with the "Wrong finding" template. Don't paste private code: the finding id and what you expected are enough.
