# Threat model

What DiffWatch must protect, from whom, and where the defences are. Covers the CLI, the GitHub Action and the GitHub App (decisions #74, #75), the static site (#77) and the opt-in AI layer (#78). The findings of the audit against this model are in [SECURITY_AUDIT.md](SECURITY_AUDIT.md).

## What is worth protecting

| Asset | Where it lives |
|---|---|
| The App's private key and webhook secret | App process memory only; removed from the environment at start |
| Installation tokens (read code, write checks and comments) | App process memory, per installation and repository, about an hour each |
| The Action's `GITHUB_TOKEN` | the Action's process, for one run |
| Users' source code, private repositories included | snapshot stores (App), the runner's checkout (Action), the user's disk (CLI) |
| Correctness of what DiffWatch posts | Check Runs and PR comments |
| Availability of the App for every installation | the shared job queue and workers |

## Who might attack, and how

1. **A pull request author:** anyone who can open a PR on a repository that uses DiffWatch, including from a fork. They control every file in the head commit:
   - code, `package.json`, `tsconfig.json`, `.gitattributes`, `.diffwatch.yml`;
   - file names, file sizes, symlinks;
   - the number of files.
2. **Someone who can reach the App's webhook URL:** anyone on the internet.
3. **Another tenant:** an installation of the same App on another account, trying to read or disturb someone else's data.
4. **A compromised or malicious dependency** of DiffWatch itself.
5. **A model provider,** for the opt-in AI layer: whatever is sent to it leaves our control.

## Threats and defences

| # | Threat | Defence | Where |
|---|---|---|---|
| T1 | PR code gets executed: install scripts, build plugins, test runners, a git diff driver | DiffWatch only reads files through git. It never checks out, installs, builds or runs anything. `git diff --no-ext-diff --no-textconv`. The Action uses `pull_request`, never `pull_request_target`. The App rebuilds commits from API data and has no checkout at all. | CLAUDE.md hard rule; `src/git/diff.ts`; `action.yml` |
| T2 | A crafted file name or content escapes into a path we write | App stores write objects named by their verified SHA-1. Store folders are named by numeric ids from the signed webhook. Tar entries are kept in memory and never written by name. | `src/github/gitObjects.ts`, `src/github/tar.ts`, `src/app/worker.ts` |
| T3 | A PR makes the analysis use unbounded CPU, memory, disk or time (huge files, deep imports, many files) | Size limits before parsing. Timeout and heap limit. In the App, also a resident-memory watchdog in a separate process, tarball and unpacked-size caps, and a cap on blob requests. Over a limit, the report says *incomplete* and is never green. | `src/limits.ts`, `src/app/runner.ts`, `src/github/snapshot.ts` |
| T4 | A PR changes how it is analysed (`.diffwatch.yml`) | The config is read from the base commit only. | `src/analyze.ts` (`loadPackages(repo, baseSha, …)`), `src/repo/config.ts` |
| T5 | Report text quotes attacker-chosen code into Markdown or HTML (link injection, broken formatting, script on the site) | Every code span built from repository text is escaped. The site escapes all report values and has a CSP without scripts. | `src/report/text.ts`, `site/render.mjs` |
| T6 | A forged or replayed webhook triggers work or writes to a PR | HMAC-SHA256 over the raw body, compared in constant time, before parsing. Delivery ids are deduplicated for 7 days, and jobs are keyed by (repository, PR, head SHA) across all states, so an old replay does nothing. | `src/app/webhook.ts`, `src/app/store.ts` |
| T7 | A forged snapshot, a tampered API response, or a truncated tree | Every blob's SHA is checked against its content, and every tree is rebuilt and its SHA checked against the commit's root tree. A truncated tree is refused. | `src/github/snapshot.ts` (decision #74) |
| T8 | One tenant reads another tenant's code | One installation token per (installation, repository), scoped to that repository. A store folder per installation and repository. The analysis process gets no token. | `src/app/auth.ts`, `src/app/worker.ts` |
| T9 | One tenant starves the others | At most `perInstallation` running jobs and 50 queued jobs per installation. A newer push supersedes older work for the same PR. | `src/app/store.ts` |
| T10 | Secrets leak through logs, errors or child processes | Known secrets and token-shaped strings are redacted in logs. Children get an environment of `PATH` and git hardening only. Secrets are deleted from `process.env` at start. | `src/app/log.ts`, `src/app/runner.ts`, `src/app/main.ts` |
| T11 | A stale run overwrites a newer result | The store checks for supersession before publishing; `publish` re-reads the PR head right before writing. | decision #68, `src/app/worker.ts` |
| T12 | Private code reaches an AI provider | Facts only, never file contents. Nothing is sent unless the repository is known to be public, and this is checked before the provider is called. No provider ships until approved. | `src/explain/grounded.ts` (decision #78) |
| T13 | A dependency is compromised | Few runtime dependencies. `--frozen-lockfile`, `--ignore-scripts` in the image. `pnpm audit` before each push. Third-party Actions pinned by SHA. Benchmark tools isolated in `bench/tools`. | `deploy/Dockerfile`, `.github/workflows/` |
| T14 | The App host is compromised through the container | Non-root user, read-only root filesystem, all capabilities dropped, `no-new-privileges`, memory, CPU and pid limits, port bound to localhost behind TLS. | `deploy/docker-compose.yml` |

## Out of scope, and why

- **What the PR's code does at runtime:** DiffWatch never runs it, by design.
- **A malicious maintainer of the repository running the CLI on their own machine:** they already control that machine and their own git config.
- **GitHub's own security:** token issuance, webhook delivery, the Actions runner.
- **Denial of service at the network level:** belongs to the hosting provider and reverse proxy in front of the App.
