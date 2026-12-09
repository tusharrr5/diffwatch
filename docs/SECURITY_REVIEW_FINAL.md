# Final security review (2026-12-09): independent review

An independent reviewer read the code (read-only) and reproduced the findings below. **H1, H2, H3 and L2 are fixed**, each with a test that failed before the fix. Every other finding is open. The release rules allow no release with an open critical or high finding; none is open now.

## High (all fixed)
- **H1:** a NUL byte in a .ts file makes `git diff -U0` treat it as binary, so every contract change in it is hidden (`src/git/diff.ts`). **Fixed:** `git diff --text` in `diff.ts` and in the risk `--numstat`. Tested with a NUL byte and with `*.ts -diff binary`. The reviewer's repro now reports BREAKING `a.ts#f`.
- **H2:** after a crash and a restart within 15 minutes, a job's leftover `running` row blocks its installation forever. `recoverExpired` runs only at start (`store.ts`, `worker.ts`). **Fixed:** `store.recoverOrphans` runs at startup and requeues every `running` row, whatever its lease (one process owns the database). An orphan out of attempts fails, and its Check Run is closed as neutral (end-to-end test).
- **H3:** a file name containing a newline shifts `cat-file --batch` answers onto the wrong files (`src/git/readAtRef.ts`). **Fixed:** `readFiles` looks up blob ids with `ls-tree -z`, requests blobs by id, and checks each answer's id and type.

## Medium
- **M1:** a crash or retry between the Check Run POST and `setCheckRun` creates duplicate Check Runs. POSTs are retried on timeout and 5xx (`rest.ts`). Fix: `external_id` and a lookup before creating; never retry non-idempotent POSTs.
- **M2:** snapshot building has no total-bytes budget and no deadline, ignores the abort signal, and does gunzip and hashing in the main process. A fork PR can exhaust bandwidth, disk, memory and the rate limit. Fix: pass the signal, add a budget and a deadline, move the heavy work off the main thread.
- **M3:** AI text with nested backtick runs gets links, images and mentions past the markup check (`grounded.ts`). Fix: reject backtick runs longer than one, or refuse backticks from the model.
- **M4:** a delivery is recorded before it is handled, so a 429, a 500 or a crash drops it for good (`server.ts`). Fix: record it in the same transaction as the enqueue.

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
