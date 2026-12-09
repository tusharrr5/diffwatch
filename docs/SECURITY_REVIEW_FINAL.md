# Final security review (2026-12-09): independent review

An independent reviewer read the code (read-only) and reproduced the findings below. **H1–H3, M1–M4 are fixed**, each with a test that failed before the fix. Of the rest, L1, L2, L4, L5, L7–L10, S1 (re-runs), S2 and two informational findings are fixed; L3, L6, S1's out-of-order remainder and the shared uid are accepted with reasons; the base-image digest is now pinned. The release rules allow no release with an open critical or high finding; none is open now.

## High (all fixed)
- **H1:** a NUL byte in a .ts file makes `git diff -U0` treat it as binary, so every contract change in it is hidden (`src/git/diff.ts`). **Fixed:** `git diff --text` in `diff.ts` and in the risk `--numstat`. Tested with a NUL byte and with `*.ts -diff binary`. The reviewer's repro now reports BREAKING `a.ts#f`.
- **H2:** after a crash and a restart within 15 minutes, a job's leftover `running` row blocks its installation forever. `recoverExpired` runs only at start (`store.ts`, `worker.ts`). **Fixed:** `store.recoverOrphans` runs at startup and requeues every `running` row, whatever its lease (one process owns the database). An orphan out of attempts fails, and its Check Run is closed as neutral (end-to-end test).
- **H3:** a file name containing a newline shifts `cat-file --batch` answers onto the wrong files (`src/git/readAtRef.ts`). **Fixed:** `readFiles` looks up blob ids with `ls-tree -z`, requests blobs by id, and checks each answer's id and type.

## Medium (all fixed; M2 in two steps)
- **M1:** a crash or retry between the Check Run POST and `setCheckRun` creates duplicate Check Runs. POSTs are retried on timeout and 5xx (`rest.ts`). **Fixed:** the App's Check Run carries `external_id: diffwatch-job-<id>`, and a retry looks it up before creating one. That POST is not retried after a timeout, a network failure or a 5xx, only after a rate limit. The Action's POSTs still retry: its Check Run is created already completed, and duplicate comments merge.
- **M2:** snapshot building has no total-bytes budget and no deadline, ignores the abort signal, and does gunzip and hashing in the main process. A fork PR can exhaust bandwidth, disk, memory and the rate limit. **Fixed in part:**
  - a download budget per snapshot (400 MB), checked against the sizes GitHub lists before any blob is fetched, and again on actual bytes;
  - a 180 s deadline;
  - cancellation at the next request;
  - gunzip now runs asynchronously, on zlib's thread pool.

  **Then fixed in full (decision #79):** the whole snapshot is built in a child process (`src/app/snapshotRunner.ts`, `snapshotChild.ts`), the same way as the analysis:
  - the server's event loop never parses tar, hashes or writes objects;
  - the deadline, a cancellation and the memory watchdog kill the child at once, even mid-computation;
  - a killed child's half-written objects (`*.tmp-<pid>`) are removed;
  - the per-file diff already ran in the analysis child.

  Tested in `test/snapshotChild.test.ts`: a child stuck in CPU work is stopped at the deadline while the parent's timers keep firing; cancellation; the memory limit; temp-file cleanup; error mapping; the token not in argv or env.

  **Residual:**
  - the snapshot child holds the installation token (scoped to one repository, valid for at most an hour), because it calls the API;
  - changed blobs still count toward the request limit whatever their type;
  - the watchdog polls every 500 ms: the container's cgroup limit is the hard memory ceiling.
- **M3:** AI text with nested backtick runs gets links, images and mentions past the markup check (`grounded.ts`). **Fixed:** AI text with a backtick run (two or more) or an escaped backtick is refused, so the simple span scan matches how GitHub renders.
- **M4:** a delivery is recorded before it is handled, so a 429, a 500 or a crash drops it for good (`server.ts`). **Fixed:** a delivery is recorded only after it was handled. Duplicates are still refused, because nothing awaits between the check and the record. Handling twice is harmless: a PR head is queued once, and the rest is idempotent.

## Low (reviewed 2026-12-09)

Each was re-checked against the code. "Beta" means a self-hosted App on a few chosen repositories; "public" means a listed App anyone can install.

| Finding | Status | Blocks beta | Blocks public |
|---|---|---|---|
| **L1:** usage details built code spans with raw backticks | **Fixed:** they use `code()`. Confirmed reachable: `ns["a`b"]` puts a backtick in a member name (`test/hardening.test.ts`) | – | – |
| **L2:** file names read as pathspecs | **Fixed** earlier (`--literal-pathspecs`) | – | – |
| **L3:** the own-comment check matches any bot's comment that starts with the marker | **Accepted.** Only an App installed on the repository can post as a bot. At worst DiffWatch fails to edit that comment (403, warning) or leaves it as is; it cannot be made to post elsewhere. Matching the bot's login would need the App's slug in the config | no | no |
| **L4:** a graceful shutdown closed the Check Run as cancelled and used up an attempt | **Fixed:** the job is requeued with its attempt given back, its Check Run stays in progress for the next start, and `stop()` now waits for the stopped jobs' handlers. This also fixed a real defect: `main.ts` closed the database while a handler could still write to it | – | – |
| **L5:** uninstall cleanup raced a running snapshot; `tokens.forget` never called | **Fixed:** the snapshot runner kills the child's whole process group and waits for it to exit; a cancelled job of a removed installation deletes its stores after that; `removeStores` forgets cached tokens. The race was real: a surviving `git init` grandchild recreated the store (seen in the test) | – | – |
| **L6:** a failed token request is retried up to 9 times | **Accepted.** 3 HTTP tries × 3 job attempts, with backoff; bounded, and a token request is idempotent | no | no |
| **L7:** a late PR event re-activated a suspended installation | **Fixed:** only `created` and `unsuspend` activate; the event is answered 202 "ignored" | – | – |
| **L8:** workflow-command injection through `::warning::`/`::error::`; token on git's command line | **Fixed:** every command goes through `workflowCommand()`, which escapes `%`, CR and LF. The Action passes the auth header to git through `GIT_CONFIG_COUNT` variables and masks the encoded form. **Not verified on GitHub** until the dogfood workflow runs on a PR | – | – |
| **L9:** no uncaught-exception handling | **Fixed:** `uncaughtException` and `unhandledRejection` are logged (redacted) and end the process with code 1; the container restarts it and H2's recovery requeues running jobs. Not covered by a test (it ends the process) | – | – |
| **L10:** comment pagination unbounded | **Fixed:** at most 30 pages (3,000 comments); past that, a new comment is posted | – | – |

## Informational

| Finding | Status | Blocks beta | Blocks public |
|---|---|---|---|
| Base image not pinned by digest | **Fixed:** both `FROM` lines use the multi-architecture index digest of `node:22-bookworm-slim` (Node 22.23.5); `deploy/verify-container.sh` passed 31 of 31 with it | – | – |
| A negative pax size could loop the tar parser forever | **Fixed:** a negative or non-numeric size is refused (`test/hardening.test.ts`). The snapshot child's deadline would have stopped it anyway since decision #79 | – | – |
| The analysis child shares a uid with every tenant's stores | **Accepted for beta.** The analysis reads files with git and never runs them, and its only input is the store it was given. A parser bug that led to arbitrary file reads could reach other tenants' stores. A per-job uid or sandbox needs a privileged container | no | yes, unless tenants trust each other |
| The logger's secrets set was never pruned | **Fixed:** issued tokens are remembered for the last 1,000 only; the webhook secret and private key stay. Token-shaped text is redacted by pattern anyway | – | – |

## Suspected

| Finding | Status | Blocks beta | Blocks public |
|---|---|---|---|
| **S1:** a re-run or late event for an old head supersedes the current head's job | **Confirmed and fixed for re-runs:** a re-run supersedes only jobs on its own commit. **Residual:** a `pull_request` event for an older head that arrives after a newer one (GitHub doesn't guarantee order) still supersedes the newer job. Publishing is safe: a stale result never overwrites the newer comment. The newest head may then stay unanalyzed until the next push or a re-run | no | no |
| **S2:** error text in the Check Run summary not code-wrapped | **Confirmed and fixed:** the reason is in a code span | – | – |
| **S3:** tarball redirects rely on Node dropping `Authorization` across origins | **Verified:** a test redirects from one local origin to another; the token reaches the first and not the second (Node's fetch) | – | – |

## Points the review asked to check

- **Single App process owns the SQLite file:** jobs are leased in one process, and H2's recovery treats every `running` row at startup as an orphan, which is correct only if one process uses the database. The compose file now sets a fixed `container_name` and binds host port 3000, so a second copy on the same host fails to start. **Not enforced in code:** two processes on the same `/data` (two hosts sharing a volume) would recover each other's running jobs. DEPLOYMENT.md says to run exactly one instance. An SQLite exclusive lock would enforce it, but would also block the documented hot backup and the verify script's read-only checks, so it was not added.
- **Check Run idempotency, webhook redelivery, crash recovery:** M1, M4 and H2, each tested.
- **Snapshot limits and cancellation:** M2, decision #79.
- **Tenant isolation:** stores per installation and repository; tokens scoped to one repository and three permissions; the uid residual above.
- **AI grounding:** M3, plus decision #78's check. The App has no AI wiring.
- **Secrets:** redacted from logs (tested), never in the analysis child's environment (tested), on the snapshot child's stdin only (tested).

**This review does not show the system is secure.** It is one independent reading of the code, and the fixes are tested against fakes. Nothing has run against real GitHub traffic.

## Test-run note

One full-suite run on 2026-12-09 timed out in `test/fixture.test.ts` ("produces identical commit SHAs on every build": 45 s, limit 20 s). The machine was under heavy load then: that run took 202 s, against 49 s for a normal one. Run alone, the test took 3.8 s, and the next full run passed 595 of 595. No limit was raised and nothing was retried; if it recurs, it needs a look.

Later on 2026-12-09:
- **An App test failed once** in 26 runs of the timing-sensitive tests (L4, L5, S2, L7), while Stryker loaded the machine. Only the summary line was kept, so the test and the cause are unknown.
- **Since then, on an idle machine:**
  - three full-suite runs: 615 of 615 each;
  - a fresh-clone run: 615 of 615.
- No timeout was raised and no retry was added.

