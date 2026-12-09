# Security audit

An audit of the code against [THREAT_MODEL.md](THREAT_MODEL.md), done on 2026-12-09 at commit `d229d50`. It includes the Phase 2a findings (A1–A14) recorded in [COMPLETION_PLAN.md](COMPLETION_PLAN.md).

**Method:**
- read the code paths for each threat;
- check each defence with a test where one exists;
- `pnpm audit` on production and all dependencies.

It is one reviewer's audit, not an external penetration test.

## Summary

| Severity | Open | Fixed in this audit | Accepted |
|---|---:|---:|---:|
| Critical | 0 | 0 | 0 |
| High | 0 | 0 | 0 |
| Medium | 0 | 2 | 0 |
| Low | 2 | 2 | 2 |

**No open critical or high finding.** That does not by itself make the App ready for production. The checks under "Not verified" need a real deployment.

## Findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| S1 | Medium | **Queue flooding.** An installation could queue unlimited jobs: many PRs, or pushes to many PRs. Running work was already capped per installation, but the queue and database were not. | **Fixed** `d229d50`: at most 50 queued per installation (`DIFFWATCH_MAX_QUEUED_PER_INSTALLATION`); a push to an already-queued PR still fits; over the cap, the webhook gets 429. Tests: store unit test and end-to-end. |
| S2 | Medium | **Disk growth.** Snapshot stores recorded `last-used` but were never deleted, so disk use grew with every repository ever analysed. | **Fixed** `d229d50`: stores unused for 14 days are deleted hourly, except those in use. End-to-end test. |
| S3 | Low | **Slow webhook senders.** The server used Node's default timeouts (5 minutes per request), so slow senders could hold connections. | **Fixed** `d229d50`: 30 s per request, 15 s for headers, 5 s keep-alive. Not load-tested. |
| S4 | Low | **Diff drivers.** `git diff` did not pass `--no-textconv`. A textconv driver needs local git config, which a PR can't change. In the App the analysis process ignores system and global config, and the store's config is our own. So this was defence in depth, not an exploitable path. | **Fixed** `d229d50`; all 30 fixture reports unchanged. |
| S5 | Low | **Webhook replay.** Webhook signatures carry no timestamp (a GitHub limitation), so a captured delivery can be replayed. | **Accepted:** a replay maps to an existing job key and does nothing (job keys are unique across all states). The only effect is a log line. |
| S6 | Low | **Job retention.** Finished jobs are kept forever, and the table grows slowly: one row per analysed head. | **Open:** add retention (for example 90 days) once real volume is known. Pruning must keep the deduplication guarantee of S5, by keeping job keys longer than delivery ids. |
| S7 | Low | **Experimental SQLite.** `node:sqlite` is marked experimental in Node 22–24. | **Accepted:** a small API surface is used, and the version is pinned by the Docker base image. Revisit at each Node upgrade (decision #75). |
| S8 | Low | **Base image digest.** The Docker base image is pinned by tag, not by digest. | **Open:** pin by digest when the image is first built ("Before going live" in APP.md). Docker wasn't running on the build machine, so the image has not been built yet. |

## Checks that passed (by threat)

| Threat | What was checked | How |
|---|---|---|
| T1 code execution | No `exec`/`execSync`/`shell: true` with repository input. git is run by `execFileSync` with argument arrays. Diffs use `--no-ext-diff --no-textconv`. The Action uses `pull_request` only. The App has no checkout. | grep of `src/`; `action.yml` |
| T2 paths | Object paths come from verified 40-hex SHAs (`objectPath` rejects anything but 40 hex characters, and writes use the SHA computed from the content). Store folders come from numeric ids validated in `parseEvent`, and a negative id is ignored (test). Tar entries are never written to disk. | code read; `test/app.test.ts`, `test/apiSnapshot.test.ts` |
| T3 resources | Child time limit, memory watchdog and cancellation each have a test. Snapshot caps (request count, tamper) have tests. The CLI limits were checked in A13. | `test/app.test.ts`, `test/apiSnapshot.test.ts`, A13 in BENCHMARK_RESULTS |
| T4 config | `.diffwatch.yml` and package manifests are loaded at `baseSha`. | `src/analyze.ts:68` |
| T5 escaping | Report code spans are escaped (`097007e`, with tests). The site escapes script and markup injection (test). The site's CSP allows no scripts. | `test/site.test.ts` and report tests |
| T6 webhooks | Bad signature gets 401; an oversized body gets 413 while still reading; a duplicate delivery is ignored; only allow-listed events are handled. | `test/app.test.ts` |
| T7 integrity | A tampered tree or blob is refused, and the Check Run says why. A hidden tree entry is caught. | `test/apiSnapshot.test.ts`, `test/app.test.ts` |
| T8 tenants | A token request names exactly one repository and three permissions (test). The token cache key is (installation, repository); invalidating installation 7 can't match 70. The child's environment has no token (test). | `test/app.test.ts`, `src/app/auth.ts` |
| T9 fairness | Per-installation claim limit (test) and queue cap (S1). | `test/app.test.ts` |
| T10 secrets | Redaction of registered secrets, `ghs_` tokens, PEM keys and Bearer values (test). Secrets are deleted from the environment at start. The smoke run's log contained no secret. | `test/app.test.ts`; smoke run on 2026-12-09 |
| T11 stale results | A superseded job is not published (end-to-end test). The Action's race was checked in M3. | `test/app.test.ts`, MANUAL_TESTS M3 |
| T12 AI privacy | Nothing is sent for private or unknown repos, and the provider is not even called (test). Only facts are sent (test). | `test/explain.test.ts` |
| T13 dependencies | `pnpm audit --prod` and `pnpm audit`: no known vulnerabilities (2026-12-09). | command output |
| T14 container | The compose file sets non-root, read-only root, `cap_drop: ALL`, `no-new-privileges`, memory, pid and CPU limits, and localhost binding. | file review only: **not run** |

## Not verified

- **Real GitHub:** an App registration, real webhooks and real installation tokens. It needs an App registered by Tushar.
- **Docker:** the image build and the container limits (cgroup memory kill, read-only root at runtime). No Docker daemon was running.
- **Load:** behaviour under concurrent webhooks.
- **External review:** an independent security review.
- **The AI provider:** none exists yet (decision #78).
