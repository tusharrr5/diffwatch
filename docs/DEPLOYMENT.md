# Deploying the DiffWatch GitHub App

How to run the self-hosted App in production: architecture, settings, GitHub configuration, TLS, storage, backups, monitoring, commands, cost and limits. `docs/APP.md` has the App's behaviour and day-to-day operation; this guide is the production checklist around it. Nothing here has been deployed. Choosing and paying for hosting is Tushar's decision (docs/RELEASE_CHECKLIST.md).

## Architecture

```
GitHub ──webhook (HTTPS)──▶ TLS reverse proxy ──▶ App container (127.0.0.1:3000)
                                                  ├─ HTTP server: /webhook, /healthz, /readyz
                                                  ├─ SQLite: jobs, deliveries, installations (/data)
                                                  ├─ worker: claims jobs, leases, retries
                                                  │    ├─ snapshot child process per job (deadline, heap, RSS limits; repo-scoped token on stdin)
                                                  │    └─ analysis child process per job (heap, time, RSS limits; no token, scrubbed env)
                                                  └─ snapshot stores: /data/stores/<installation>/<repo>.git
App ──REST API (installation token, one repo)──▶ GitHub: files, Check Runs, PR comments
```

- One process, one container, one SQLite file. There is no external database, queue or cache.
- **Run exactly one instance per data volume.** At startup the App requeues every job marked running, as an orphan of a crash (H2); a second process on the same `/data` would take over the first one's running jobs. The compose file's fixed `container_name` and host port stop a second copy on one host; nothing stops two hosts sharing one volume, so don't.
- Each job runs two child processes, one after the other: the snapshot (decision #79), then the analysis. At `DIFFWATCH_CONCURRENCY=2`, at most two children run at once.
- Files are read through the GitHub API into a bare git store and rebuilt with verified object SHAs (decision #74). The analyzed code is never cloned, checked out, installed or run.
- An analysis runs in a child process. That process has a V8 heap limit, a time limit and an RSS watchdog. **The watchdog polls; it is not a hard ceiling.** The hard ceiling is the container's cgroup memory limit (`mem_limit` = `memswap_limit` = 6 GiB), which the kernel enforces for the server and every child together. The same goes for CPU (`cpus: 2`) and process count (`pids_limit: 256`).

## What you need

| Item | Requirement |
|---|---|
| Host | Linux x86-64 or arm64 with Docker. 2 vCPU, 8 GB RAM (6 GiB for the container, the rest for the OS and proxy), 20 GB disk |
| Domain | A DNS name pointing at the host, for the webhook URL |
| TLS | A certificate for that name. GitHub sends webhooks only to HTTPS for a production App; the App itself speaks plain HTTP on 127.0.0.1 |
| GitHub App | Registered from `deploy/app-manifest.json` (docs/RELEASE_CHECKLIST.md, step 6) |
| Secrets | App private key (`.pem`), webhook secret (`openssl rand -hex 32`) |
| Node | Only inside the image (`node:22-bookworm-slim`; the App needs 22.13+ for `node:sqlite`) |

## Environment variables

Required:

| Variable | Value |
|---|---|
| `DIFFWATCH_APP_ID` | The App ID from the App's settings page |
| `DIFFWATCH_WEBHOOK_SECRET` | The webhook secret, at least 20 characters; the same value as on GitHub |
| `DIFFWATCH_APP_PRIVATE_KEY_PATH` | Path to the key file inside the container; the compose file mounts it at `/run/secrets/github_app_key` |

`DIFFWATCH_APP_PRIVATE_KEY` (the PEM text itself) also works, but a file mounted as a secret keeps the key out of `docker inspect`.

Optional, with defaults: see `deploy/app.env.example` and the sizing table in `docs/APP.md`. The ones that matter in production are `DIFFWATCH_CONCURRENCY` (2), `DIFFWATCH_MAX_RSS_MB` (2448), `DIFFWATCH_MAX_QUEUED_PER_INSTALLATION` (50) and `DIFFWATCH_STORE_MAX_AGE_DAYS` (14). If you raise concurrency, raise `mem_limit` to at least `CONCURRENCY × MAX_RSS_MB + 300 MB`.

Never put secrets in the image, the repository, the compose file or a shell history. `deploy/app.env` and `deploy/*.pem` are in `.gitignore`.

## GitHub App settings

From `deploy/app-manifest.json`:

- **Repository permissions:** Contents read, Checks read and write, Pull requests read and write, Metadata read. Nothing else, and no organization or account permissions.
- **Events:** Pull request, Check run, Check suite. Installation events are always sent.
- **Webhook URL:** `https://<your domain>/webhook`. **Webhook secret:** the value of `DIFFWATCH_WEBHOOK_SECRET`. SSL verification stays **enabled**.
- **Installable by:** only this account, until the release is approved.

## Domain and HTTPS

Put a reverse proxy in front that terminates TLS and forwards to `127.0.0.1:3000`. Caddy is the shortest; it gets and renews a Let's Encrypt certificate itself (free):

```
diffwatch.example.com {
    reverse_proxy 127.0.0.1:3000
    request_body {
        max_size 6MB
    }
}
```

- The App caps webhook bodies itself at `DIFFWATCH_MAX_WEBHOOK_BYTES` (5 MiB). The proxy cap stops larger bodies earlier.
- Expose only ports 80 and 443. The App's port stays bound to 127.0.0.1 (compose file).
- `/healthz` and `/readyz` reveal nothing sensitive, but they need not be public: you can restrict them to the monitoring source in the proxy.

## Storage

- `/data` is a named Docker volume holding the SQLite database (`diffwatch.sqlite`, plus `-wal` and `-shm` files) and the snapshot stores.
- The database stays small: job rows and delivery ids, pruned after 7 days.
- The stores grow with the number of repositories and are caches. Unused ones are deleted after `DIFFWATCH_STORE_MAX_AGE_DAYS`. Plan a few GB per hundred active repositories, and watch disk use.
- The root filesystem is read-only, and `/tmp` is a 256 MB tmpfs.

## Backup and recovery

- **What to back up:** only `diffwatch.sqlite`. Stores rebuild themselves. Keys and secrets belong in your secret manager, not in `/data` backups.
- **Online backup** (the image has no `sqlite3` binary; Node's built-in SQLite writes a consistent copy):

  ```bash
  docker exec diffwatch-app node --disable-warning=ExperimentalWarning -e "new (require('node:sqlite').DatabaseSync)('/data/diffwatch.sqlite').exec(\"VACUUM INTO '/data/backup-$(date +%F).sqlite'\")"
  ```

  ```bash
  docker cp diffwatch-app:/data/backup-$(date +%F).sqlite ./backups/
  ```

- **Restore:** stop the container, copy the backup over `/data/diffwatch.sqlite` (and delete the `-wal` and `-shm` files), then start it. Jobs whose lease (15 minutes) expired go back to the queue, and the log says `worker.recovered`.
- **Losing the database** loses only queued and unfinished jobs. The next push to a PR queues it again. A Check Run left "in progress" by a lost job stays that way until that PR's next push or a re-run.

## Monitoring

- **Health:** the image's `HEALTHCHECK` polls `/readyz` every 30 s. `/readyz` answers 503 when the database fails or the worker loop has stalled. Point an external uptime check at `https://<domain>/healthz`.
- **Logs:** one JSON line per event on stdout (`docker logs`). Known secrets and token-shaped strings are redacted. Events worth an alert:
  - `job.failed`: retries exhausted;
  - `webhook.bad-signature`, repeatedly: a wrong secret or someone probing;
  - `webhook.queue-full`: an installation hit the queue cap;
  - `job.retry`, in bursts: GitHub API trouble;
  - any `level":"error"` line.
- **Resources:** `docker stats diffwatch-app`. A container OOM kill shows as a restart (`docker inspect -f '{{.RestartCount}}'`).

## Deployment commands

The compose file needs the Docker Compose plugin (`docker compose version`). On a Mac with Homebrew: `brew install docker-compose`. Without Compose, `deploy/verify-container.sh` shows the equivalent `docker run` flags.

```bash
git clone https://github.com/tusharrr5/diffwatch.git && cd diffwatch
```

```bash
cp deploy/app.env.example deploy/app.env && chmod 600 deploy/app.env
```

Fill in `DIFFWATCH_APP_ID` and `DIFFWATCH_WEBHOOK_SECRET` in `deploy/app.env` with an editor. Then copy the private key to `deploy/github-app-key.pem`:

```bash
chmod 644 deploy/github-app-key.pem
```

The container's unprivileged user must be able to read the key. On a shared host, use your platform's secret store instead.

```bash
deploy/verify-container.sh
```

Expected: every line `PASS`, ending with "All container checks passed." This uses a throwaway key and secret, and sends nothing to GitHub.

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

```bash
curl -fsS http://127.0.0.1:3000/readyz
```

Expected: `{"database":true,"worker":true,"running":0}`. Then, on GitHub, the App's "Advanced" tab shows the `ping` delivery answered 200.

**Upgrade:**

```bash
git pull --ff-only && docker compose -f deploy/docker-compose.yml up -d --build
```

Migrations run at start. Running jobs get 25 s to finish, then go back to the queue.

**Before going live:** pin the base image by digest in `deploy/Dockerfile`. Get the digest with `docker buildx imagetools inspect node:22-bookworm-slim`.

## Operating cost

No price was checked for this guide, and none should be taken from it. What it needs:

- one VM with 2 vCPU, 8 GB RAM and 20 GB disk, running all the time;
- a domain name;
- outbound HTTPS to api.github.com.

Free parts: TLS certificates (Let's Encrypt), the GitHub API and App, Docker, Caddy. Some providers' free tiers offer VMs of this size, subject to their terms and capacity; check them before choosing. Most free tiers have 1 GB RAM or less, which is not enough. The AI explanation layer is not wired into the App, so the App has no AI cost.

## Scaling limits

- **One instance.** Leases and deduplication live in one SQLite file, so two App containers must not share `/data`, and there is no horizontal scaling.
- **Throughput:**
  - `DIFFWATCH_CONCURRENCY` analyses at a time, 2 by default;
  - one per installation at a time;
  - up to 50 queued per installation.
  - Analyses took 1–20 s on the benchmark repositories, and up to the 300 s timeout on very large ones.
- **Big repositories:** a repository whose analysis needs more than the heap limit gets an incomplete report, not a crash. Raising limits means raising `mem_limit` with them.
- **GitHub rate limits:** about 5 API requests per PR plus one tarball per new commit. The installation rate limit (5,000 an hour or more) is the ceiling per installation.
- **Not verified:** behaviour under real multi-tenant load, and on a real registered App (docs/RELEASE_CHECKLIST.md, steps 6–9).
