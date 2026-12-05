# Architecture

DiffWatch compares two git refs of a local TS repo and reports which exported contracts
changed, who depends on them, and which tests to run. It only reads files (via `git show`);
it never checks out, installs or runs the analyzed repo.

## Pipeline

```
git refs ──► 1 Diff ──► 2 Symbols ──► 3 Contracts ──► 4 Consumers ──► 5 Tests ──► 6 Report
            FileChange[]  ChangedExport[]  Finding.changes  Consumer[]     TestHit[]   Report
```

| Stage | File(s) | Takes | Returns | Status |
|---|---|---|---|---|
| 1 Diff | `src/git/diff.ts`, `src/git/readAtRef.ts` | repo, base, head | `FileChange[]` | not built |
| 2 Symbols | `src/symbols/changedExports.ts` | `FileChange[]`, file contents | `ChangedExport[]` | not built |
| 3 Contracts | `src/contracts/signature.ts`, `compare.ts` | `ChangedExport` | `ContractChange[]` | not built |
| 4 Consumers | `src/graph/resolve.ts`, `buildGraph.ts`, `consumers.ts` | repo files at a ref | `Consumer[]` per export | not built |
| 5 Tests | `src/impact/tests.ts` | graph, changed export | `TestHit[]` | not built |
| 6 Report | `src/report/text.ts`, `json.ts` | `Finding[]` etc. | text / JSON | not built |
| Glue | `src/analyze.ts`, `src/cli.ts` | CLI flags | prints report | not built |

All shared data shapes are in `src/types.ts`.

## Testing

- `fixtures/sample/` holds a tiny TS project (`base/`) and one folder per known change (`changes/<tag>/`).
- `fixtures/build-fixture.sh` turns it into a git repo with deterministic SHAs; `test/global-setup.ts` runs it into a temp folder before tests.
- `fixtures/expected/<tag>.json` is the exact report DiffWatch must produce for `--base base --head <tag>`. These are written before the analyzer and are the spec.

Design choices and their reasons: see `docs/decisions.md`.
