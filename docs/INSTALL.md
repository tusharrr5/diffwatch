# Installing and running DiffWatch

Four ways to use it. All of them read files from git and never run the analyzed repository's code.

| Way | Needs | Status |
|---|---|---|
| CLI | Node 20+, pnpm, git | released (`v0.1.1`); not on npm |
| GitHub Action | a workflow file | released (`v0.1.1`, `@v0`) |
| GitHub App | Node 22.13+ or Docker, a registered App, a public HTTPS host | self-hosted; tested locally against a simulated GitHub only |
| Website | Node 20+, Python 3 for the preview server | published at https://tusharrr5.github.io/diffwatch/ |

## CLI

```bash
git clone https://github.com/tusharrr5/diffwatch.git
cd diffwatch
pnpm install --frozen-lockfile
pnpm build
pnpm diffwatch analyze --repo /path/to/your-ts-repo --base main --head my-branch
```

- `--json`: machine-readable output.
- `--risk`: a review-risk heuristic, a ranking signal and not a probability.
- `--explain`: a plain-words summary. Without `ANTHROPIC_API_KEY` **and** `--repo-public` it uses the report's own wording and sends nothing.
- **Exit codes:** 0 ok; 2 DiffWatch failed (bad ref, not a git repo); 3 the report is incomplete (a limit was hit).

**To try it without a repository of your own,** build the fixture repo the tests use:

```bash
bash fixtures/build-fixture.sh /tmp/diffwatch-demo
```

```bash
pnpm diffwatch analyze --repo /tmp/diffwatch-demo --base base --head return-type
```

## GitHub Action

```yaml
# .github/workflows/diffwatch.yml
name: DiffWatch
on: pull_request
permissions:
  contents: read
  checks: write
  pull-requests: write
jobs:
  diffwatch:
    runs-on: ubuntu-latest
    steps:
      - uses: tusharrr5/diffwatch@v0
```

The inputs (`fail-on-breaking`, `ai-explanations`, `anthropic-api-key`, …) are in the README, "On pull requests". Pull requests from forks get a read-only token, so their report goes to the job summary only.

## GitHub App (self-hosted)

The App needs a registration on GitHub and a public HTTPS address: `docs/RELEASE_CHECKLIST.md`, items 6–9 and 11; operation: `docs/APP.md` and `docs/DEPLOYMENT.md`.

**Start it locally to see it run,** with a throwaway key and no registration. It answers health checks and waits for webhooks; it calls GitHub only when an event arrives:

```bash
pnpm build && mkdir -p /tmp/dw-app && openssl genrsa -out /tmp/dw-app/key.pem 2048
```

```bash
DIFFWATCH_APP_ID=1 DIFFWATCH_APP_PRIVATE_KEY_PATH=/tmp/dw-app/key.pem DIFFWATCH_WEBHOOK_SECRET=$(openssl rand -hex 32) DIFFWATCH_DATA_DIR=/tmp/dw-app/data DIFFWATCH_HOST=127.0.0.1 PORT=3000 pnpm app
```

```bash
curl -s http://127.0.0.1:3000/healthz
```

Expect `{"ok":true}`; `/readyz` answers `{"database":true,"worker":true,"running":0}`. Stop it with Ctrl-C.

**In a container,** once `deploy/app.env` and `deploy/github-app-key.pem` exist (checklist item 7):

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

**Check the container itself:** `deploy/verify-container.sh` builds the image, starts it with throwaway secrets and checks limits, signatures, persistence and shutdown. It sends nothing to GitHub.

## Website preview

```bash
node site/build.mjs && python3 -m http.server 8765 --bind 127.0.0.1 --directory site/dist
```

Open http://127.0.0.1:8765. The pages work under any path prefix, including GitHub Pages' `/diffwatch/`. The reports on it are recorded examples (`site/record.mjs`), not live analyses. Publishing it is checklist item 10.
