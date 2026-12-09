# Resume bullet points

Each bullet names its evidence. Pick 3–4.

- **Built DiffWatch,** a TypeScript change-impact analyzer: it reports changed exported contracts, their dependents and the tests to run for a pull request, using the TypeScript compiler API and a single-pass import graph. Ships as a CLI, a released GitHub Action and a self-hosted GitHub App. *(README; `v0.1.1` release; https://diffwatch.tusharbhojwani.tech)*
- **Designed a pre-registered benchmark** against a `findReferences` oracle:
  - 0.978 precision and 0.982 recall on a final held-out set of 60 commits from six open-source repositories, on the 37.6% of claims the oracle could judge;
  - file-level tools (madge, dependency-cruiser) on the same commits had precision 0.138 and recall 0.652, with all their answers scored;
  - an earlier failed held-out round is reported alongside. *(`docs/BENCHMARK_RESULTS.md`)*
- **Built a multi-tenant GitHub App backend in Node.js:**
  - HMAC-verified webhooks and a SQLite job queue with deduplication, leases and crash recovery;
  - repository-scoped installation tokens;
  - snapshots read through the REST API and verified by git object hashes;
  - each snapshot and analysis in a child process with deadline, heap and memory limits. *(`src/app/`, decisions #74, #75, #79)*
- **Fixed every high and medium finding of an independent security review** (hostile file names hiding changes, crash recovery, duplicate Check Runs, unbounded downloads), each with a regression test written first. 615 automated tests, all passing in CI on Node 24. *(`docs/SECURITY_REVIEW_FINAL.md`)*
- **Evaluated a review-risk heuristic on repository history:** AUC 0.783 for ranking later-fixed changes, against 0.614 for change size alone; documented as a ranking signal, not a probability. *(Q6)*

**Don't claim:** production users, a hosted service, npm downloads, or "AI-powered analysis". None of these is true: the analysis is deterministic, and AI only optionally rewords it.
