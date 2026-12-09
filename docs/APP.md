# The DiffWatch GitHub App

The App runs the same analysis as the CLI and the Action, triggered by GitHub webhooks instead of a workflow. Design: decisions #74 (how it reads a PR through the API) and #75 (server, jobs, isolation). Code: `src/app/`, `src/github/`.

**Status:** built and tested locally against a fake GitHub (`test/app.test.ts`). The entry point has been smoke-tested as a process. **Not yet done:** registering it on GitHub, running it against real webhooks, building the Docker image (no Docker daemon was running on the build machine). Those steps are in the checklist at the end. Nothing here is deployed.

## What it does on a pull request

1. GitHub sends `pull_request` (`opened`, `synchronize`, `reopened`, `ready_for_review`).
2. The server checks the HMAC signature on the raw bytes, drops a delivery it has seen, and queues a job keyed by (repository, PR, head SHA). A newer push supersedes queued work and stops running work for the same PR.
3. A worker takes the job and asks for an installation token scoped to that one repository. It creates an in-progress Check Run named **DiffWatch**.
4. It reads both commits through the REST API into a local git store, verifying every blob and the root tree SHA (decision #74).
5. It runs the analysis in a child process with time, heap and resident-memory limits, with no token in that process. The snapshot before it is built in its own child process too (decision #79), so a large pull request can't block webhooks or health checks.
6. It checks the result isn't stale, then completes the Check Run and writes or updates the one sticky comment. This is the same `publish` code as the Action.

A "Re-run" on the DiffWatch check analyzes the head again. Closing a PR cancels its queued work. Uninstalling cancels every job of the installation and deletes its stored snapshots.

## Register the App (Tushar, on github.com)

1. Settings → Developer settings → GitHub Apps → **New GitHub App**. Or use the manifest in `deploy/app-manifest.json`: replace `YOUR-HOST`, then follow GitHub's "Registering a GitHub App from a manifest" flow.
2. **Permissions** (repository): Contents **read**, Checks **read & write**, Pull requests **read & write**, Metadata **read**. Nothing else.
3. **Events:** Pull request, Check run, Check suite. Installation events are always sent.
4. **Webhook URL:** `https://<your host>/webhook`. **Webhook secret:** `openssl rand -hex 32`, the same value as `DIFFWATCH_WEBHOOK_SECRET`.
5. **Where can it be installed:** "Only on this account" until the release checkpoint is passed.
6. Generate a **private key**. Keep it outside the repository, or as `deploy/github-app-key.pem`, which `.gitignore` excludes. Note the **App ID**.
7. Install the App on the sandbox repository only (`tusharrr5/diffwatch-sandbox`) for the first run.

Claude does not do these steps: they create an account-level resource and handle the private key.

## Run it

Locally, without Docker (Node 22.13+):

```bash
pnpm install && pnpm build
```

```bash
DIFFWATCH_APP_ID=... DIFFWATCH_APP_PRIVATE_KEY_PATH=./key.pem DIFFWATCH_WEBHOOK_SECRET=... pnpm app
```

GitHub must reach the webhook URL. For a local trial, forward it with a tunnel you trust. GitHub's own `gh webhook forward` works for repository webhooks, but not for App webhooks. Or use a smee.io channel, which relays payloads through a third party: use it only with the sandbox.

With Docker, from the repository root:

```bash
cp deploy/app.env.example deploy/app.env
```

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

The compose file sets the operating-system limits: memory (`mem_limit`, a cgroup), CPU, process count, a read-only root filesystem, no capabilities, `no-new-privileges`. Serve it behind a TLS reverse proxy; it listens on 127.0.0.1 only.

### Settings

All settings are environment variables, listed in `deploy/app.env.example`. The ones to size:

| Setting | Default | Meaning |
|---|---|---|
| `DIFFWATCH_CONCURRENCY` | 2 | analyses at once, all installations |
| `DIFFWATCH_PER_INSTALLATION` | 1 | at once per installation (fairness) |
| `DIFFWATCH_MAX_QUEUED_PER_INSTALLATION` | 50 | queued per installation; more get 429 |
| `DIFFWATCH_STORE_MAX_AGE_DAYS` | 14 | snapshot stores unused this long are deleted |
| `DIFFWATCH_TIMEOUT_SECONDS` | 300 | per analysis; over it, an incomplete report |
| `DIFFWATCH_MAX_HEAP_MB` | 2048 | V8 heap of the analysis process |
| `DIFFWATCH_MAX_RSS_MB` | heap + 400 | whole analysis process, polled; peak RSS ran about 300 MB above the heap limit in the A13 measurement |

Size the container's memory for `CONCURRENCY × MAX_RSS_MB` plus about 300 MB for the server.

## Operating it

- **Probes:** `GET /healthz` (process up) and `GET /readyz` (database answers and the worker loop ran recently; 503 otherwise).
- **Logs:** one JSON line per event on stdout. Known secrets and token-shaped strings (`ghs_…`, PEM keys, JWTs, `Authorization` values) are replaced with `[redacted]` before writing.
- **State:** `/data/diffwatch.sqlite` (jobs, deliveries, installations) and `/data/stores/<installation>/<repo>.git` (snapshots; caches, safe to delete, pruned after 14 days unused).
- **Backups:**
  - The database holds only job state and delivery ids. Losing it means unfinished jobs are lost; the next push re-queues them. A nightly copy is enough: stop the App, copy `/data/diffwatch.sqlite*`. Or, with the App running, write a consistent copy with Node's SQLite (the image has no `sqlite3` binary): see "Backup and recovery" in `docs/DEPLOYMENT.md`.
  - The stores need no backup.
  - The private key and webhook secret belong in your secret manager, not in backups of `/data`.
- **Restore:** put the database file back and start the App. Leases that expired while it was down go back to the queue (`worker.recovered` in the log).
- **Upgrades:** migrations run at start, in order, each in a transaction. An older App refuses to open a database migrated by a newer one.
- **Rotating secrets:**
  - **Webhook secret:** change it on GitHub and in `app.env`, then restart. Deliveries signed with the old secret during the switch are refused (401); redeliver them from the App's "Advanced" tab.
  - **Private key:** add a new key on GitHub, deploy it, then delete the old one.

## Cost estimate (rough, before any real load)

Measured inputs (docs/BENCHMARK_RESULTS.md):
- analyses take 1–20 s on the benchmark repos;
- peak memory is about 1–1.3 GB on the largest benchmark repos with default limits.

Assumptions: two analyses at once, a few hundred PR events a day.

- **Compute:** one VM or container with 2 vCPU and 4–6 GB of memory. At common cloud and VPS prices, that is roughly the price of a small-to-medium VPS a month. Check current prices with the provider: **no price was verified here.**
- **Disk:** a few GB for stores. They grow with the number of repositories, and can be pruned.
- **GitHub API:** free. The installation rate limit (5,000 requests an hour or more) is the real limit. A PR costs about 5 requests plus one tarball per commit not stored yet, or one per missing file when fewer than 50 are missing.
- **No paid service is required.** Choosing and paying for hosting is Tushar's decision.

## Security notes

- The analysis never runs the analyzed repository's code (CLAUDE.md). The App reads it through the API, never clones or builds it.
- **Tokens:**
  - an installation token is scoped to one repository and three permissions;
  - it is kept in memory only, and refreshed before it expires;
  - it is never passed to the analysis process.
- **Tenants:** each installation has its own store folder. A job can only receive a token for its own installation and repository.
- **Webhooks:** checked before parsing, size-capped, an event allowlist, deduplicated.
- See `docs/THREAT_MODEL.md` and `docs/SECURITY_AUDIT.md`.

## Before going live (checklist)

- [ ] Register the App, install it on the sandbox (steps above).
- [ ] Build the Docker image; pin `node:22-bookworm-slim` by digest in `deploy/Dockerfile`.
- [ ] Run one real PR on the sandbox: Check Run in progress → completed, one comment, re-run works, a second push supersedes.
- [ ] Uninstall from the sandbox: jobs cancelled, store deleted (log `installation.removed`).
- [ ] Choose hosting (Tushar), set up TLS, set the webhook URL.
- [ ] The study checkpoint in CLAUDE.md is passed before any public listing.
