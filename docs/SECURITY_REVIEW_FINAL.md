# Final security review (2026-12-09): independent review

An independent reviewer read the code (read-only) and reproduced the findings below. **H1–H3, M1–M4 and L2 are fixed**, each with a test that failed before the fix. The low and informational findings are open. The release rules allow no release with an open critical or high finding; none is open now.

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

## Low
- **L1:** `usageDetail` builds code spans with raw backticks. Use `code()`.
- **L2 (fixed):** file names were read as pathspecs; every git call now passes `--literal-pathspecs`.
- **L3:** the own-comment check matches any bot.
- **L4:** a graceful shutdown marks the Check Run cancelled and uses up an attempt.
- **L5:** uninstall cleanup races a running snapshot, and `tokens.forget` is never called.
- **L6:** a failed token request is retried up to 9 times.
- **L7:** a late analyze event re-activates a suspended installation.
- **L8:** Action workflow-command injection through `::warning::`/`::error::` messages, and the token visible on git's command line.
- **L9:** no uncaught-exception handling in the runner and worker callbacks.
- **L10:** comment pagination is unbounded.

## Informational
- The base image is not pinned by digest.
- A negative pax size can make the tar parser loop forever.
- The analysis child shares a uid with every tenant's stores.
- The logger's secrets set is never pruned.

## Suspected
- **S1:** a re-run or late event for an old head supersedes the current head's job.
- **S2:** error text in the Check Run summary is not code-wrapped.
- **S3:** tarball redirects rely on Node dropping `Authorization` across origins.

## Test-run note

One full-suite run on 2026-12-09 timed out in `test/fixture.test.ts` ("produces identical commit SHAs on every build": 45 s, limit 20 s). The machine was under heavy load then: that run took 202 s, against 49 s for a normal one. Run alone, the test took 3.8 s, and the next full run passed 595 of 595. No limit was raised and nothing was retried; if it recurs, it needs a look.
