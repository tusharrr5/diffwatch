# Release checklist: what only Tushar can do

Every step that needs your account, your browser, your money or your decision. Each one has the exact place to go, what to do, and what you should see. Results that GitHub records (`gh run view`, `gh api`) can be read afterwards and written into `docs/PROGRESS.md`; the steps themselves are yours.

**Never paste a key, token, secret or password into the chat, and never commit one.** Secrets go in environment variables you type into your own terminal, in `deploy/app.env` (git-ignored), or in GitHub's secret settings.

## What each step gates

| # | Step | Blocks |
|---|---|---|
| 13 | Personal study checkpoint | **every release** (CLAUDE.md) |
| 14 | Approve the release | **every release** |
| 1 | Fork PR verification (M1) | **v0.2.0** (the Action's fork behaviour is untested on GitHub) |
| 2 | M2 job summary | **v0.2.0** (one look; 1 minute) |
| 3 | Feedback links (M4) | **v0.2.0** (they appear in every PR comment) |
| 4 | Private vulnerability reporting | **v0.2.0** (SECURITY.md points to it; it is off) |
| 5 | Start Colima, verify the image | **done locally** 2026-12-09 (31 of 31 checks); repeat on the host |
| 6 | Register the GitHub App | **App go-live** |
| 7 | App private key and webhook secret | **App go-live** |
| 8 | Install the App on the sandbox | **App go-live** |
| 9 | A genuine App analysis | **App go-live** |
| 11 | Choose and set up App hosting | **App go-live** (paid; your decision) |
| 10 | Deploy the website | **done** at tusharrr5.github.io/diffwatch; custom domain waits for DNS (step 10) |
| 12 | Live AI verification | optional (costs API credits) |

The CLI and the Action can be released (v0.2.0) without the App: steps 5–9 and 11 gate only the App.

---

## 1. Genuine fork PR verification (M1)

Needs a second GitHub account (B). Full procedure: `docs/MANUAL_TESTS.md`, "M1" and "M1 without making anything public".

1. As yourself, open https://github.com/tusharrr5/diffwatch-sandbox/settings/access → **Add people** → account B, role **Read**.
2. Open https://github.com/tusharrr5/diffwatch-sandbox/settings/actions → *Fork pull request workflows in private repositories* → tick **Run workflows from fork pull requests**. Leave **Send write tokens** and **Send secrets** unticked. Save.
   - If that section isn't there, stop: the test then needs a public repo, which needs your approval.
3. Make sure the sandbox workflow uses the commit under test: `uses: tusharrr5/diffwatch@<full SHA of main>`.
4. As B: accept the invitation, fork the sandbox, add a required parameter to an exported function, and open a PR to `tusharrr5/diffwatch-sandbox`.
5. **Expect:**
   - a `::notice::` saying the PR is from a fork;
   - the full report, with the BREAKING finding, on the run's Summary page;
   - no DiffWatch Check Run and no comment;
   - a green job;
   - in "Set up job" → `GITHUB_TOKEN Permissions`, read-only values.
6. Do steps 7–8 of M1: a file named ``src/a`b.ts`` and a broken `.diffwatch.yml`.
   - **Expect:** the base config is used, and the path renders inside a code span.
7. Afterwards: remove B (same Access page) and untick the fork setting.
8. Record the run link and the result in `docs/MANUAL_TESTS.md`, "Results".

## 2. M2 job summary inspection

1. Open https://github.com/tusharrr5/diffwatch-sandbox/actions/runs/48106050873.
2. On the **Summary** page, scroll below the job list.
3. **Expect:** the DiffWatch report, with a BREAKING finding for `formatPrice`.
4. Record "summary present" (or what you saw) in the M2 row of `docs/MANUAL_TESTS.md`, "Results".

## 3. Public and private feedback link verification (M4)

**Do not submit any form during this test.**

1. **Private:** open https://github.com/tusharrr5/diffwatch-sandbox/pull/1 and click **Not useful?** in the DiffWatch comment.
   - **Expect:** a new-issue form on `tusharrr5/diffwatch`, titled `Not useful: function finding 2f253be0fa8d`.
   - Its body has no file path, symbol name, repo name or PR link.
   - Close the tab.
2. Push any commit to that PR, wait for the run, and click the link again.
   - **Expect:** the same 12 characters.
3. **Public:** this needs a public repo with the Action on it, and creating one needs your approval.
   - **Expect:** the title `Not useful: <path>#<name>`, and a body with the finding, its severity and rules, and the PR URL.
   - If you don't want a public test repo, say so: the public half is then recorded as not verified.

## 4. Enable private vulnerability reporting

1. Open https://github.com/tusharrr5/diffwatch/settings/security_analysis.
2. Find **Private vulnerability reporting** and click **Enable**.
3. **Check in a terminal:**

   ```bash
   gh api repos/tusharrr5/diffwatch/private-vulnerability-reporting
   ```

   **Expect:** `{"enabled":true}` (it is `false` today, checked 2026-12-09). The repository's Security tab now shows **Report a vulnerability**.

## 5. Start Colima and verify the Docker image

**Done on 2026-12-09:** all 31 checks passed in the `diffwatch` profile, and the base image is pinned by digest. Repeat it on the production host before go-live (step 11), and here after changing the Dockerfile.

Your existing Colima profiles (`meshery-9392`, `rb-audit`, `relaybox-phase1`) belong to other projects. A separate profile leaves them alone. Note that `colima start` makes its profile the default Docker context. Afterwards, `docker context use colima-meshery-9392` puts back the one you had:

```bash
colima start --profile diffwatch --cpu 2 --memory 8 --disk 20
```

```bash
cd ~/Desktop/diff && DOCKER_CONTEXT=colima-diffwatch deploy/verify-container.sh
```

`DOCKER_CONTEXT` applies to this one command only; `docker context use` would change the default for your other projects too. The script needs plain `docker build` and `docker run`: no Compose plugin, no buildx.

**Expect:** every line `PASS`, ending with "All container checks passed."
- The checks cover: image build, start, `/healthz` and `/readyz`, non-root user, read-only root, writable `/data`, 6 GiB memory with no swap, 256 pids, 2 CPUs, dropped capabilities, webhook signatures, duplicate deliveries, SQLite on the volume, graceful stop, restart recovery, an empty `/tmp`, and no secret in the logs.
- It uses a throwaway key and secret, and sends nothing to GitHub.
- A `FAIL` prints the container log: keep the output, it is what the fix starts from.

The base image is already pinned (`deploy/Dockerfile`). To update it later, pull the tag, read the new digest, put it in both `FROM` lines, and run the script again:

```bash
DOCKER_CONTEXT=colima-diffwatch docker pull node:22-bookworm-slim && DOCKER_CONTEXT=colima-diffwatch docker inspect --format '{{index .RepoDigests 0}}' node:22-bookworm-slim
```

Afterwards, `colima stop --profile diffwatch` frees the memory.

## 6. Register the GitHub App

Do this after step 11, once you have the host name (or a tunnel URL, step 9).

1. Open https://github.com/settings/apps/new.
2. **Name:** your choice, for example `DiffWatch Sandbox`. **Homepage URL:** `https://github.com/tusharrr5/diffwatch`.
3. **Webhook:** Active. **URL:** `https://<your host>/webhook`. **Secret:** from step 7. SSL verification **enabled**.
4. **Repository permissions:** Checks **Read and write**, Contents **Read-only**, Pull requests **Read and write**, Metadata **Read-only**. Nothing else.
5. **Subscribe to events:** Check run, Check suite, Pull request.
6. **Where can this GitHub App be installed?** **Only on this account.**
7. **Create GitHub App.** Note the **App ID** shown at the top of the next page.

## 7. Create the App private key and webhook secret

**Webhook secret,** generated straight into the git-ignored settings file, never shown in chat:

```bash
cd ~/Desktop/diff && cp deploy/app.env.example deploy/app.env && chmod 600 deploy/app.env
```

```bash
sed -i '' "s/^DIFFWATCH_WEBHOOK_SECRET=.*/DIFFWATCH_WEBHOOK_SECRET=$(openssl rand -hex 32)/" deploy/app.env
```

```bash
grep WEBHOOK_SECRET deploy/app.env
```

Copy the value after `=` into the App's **Webhook secret** field (step 6.3). Put the App ID in `deploy/app.env` as `DIFFWATCH_APP_ID=<id>` with an editor.

**Private key:** on the App's settings page, **Private keys → Generate a private key**. A `.pem` file downloads.

```bash
mv ~/Downloads/<app-name>.*.private-key.pem ~/Desktop/diff/deploy/github-app-key.pem && chmod 644 ~/Desktop/diff/deploy/github-app-key.pem
```

```bash
git -C ~/Desktop/diff status --short deploy
```

**Expect:** no output. Both files are git-ignored, and anything listed here would be committable: stop and fix `.gitignore` before going on.

## 8. Install the App on the sandbox repository

1. On the App's page, open **Install App** and click **Install** next to `tusharrr5`.
2. Choose **Only select repositories → `tusharrr5/diffwatch-sandbox`**, then **Install**.
3. **Expect:** the App's **Advanced** tab shows an `installation` delivery, answered 202 if the App is already running.

## 9. Run a genuine GitHub App analysis

1. Start the App:
   - **On a host (step 11):** `docker compose -f deploy/docker-compose.yml up -d --build`. Needs the Compose plugin; `docs/DEPLOYMENT.md` has the alternative.
   - **On your laptop, for a first trial:** `docker compose …` the same way, plus a tunnel to port 3000 whose HTTPS URL you put in the App's webhook URL. A smee.io channel works, but it relays webhook payloads (repository metadata, not code) through a third party: use it with the sandbox only.
2. Push a commit to a sandbox PR that changes an exported signature.
3. **Expect:**
   - a **DiffWatch** Check Run that goes from *in progress* to *completed*, neutral when something breaks;
   - one PR comment, with the same report the CLI gives for that commit pair;
   - in `docker logs`: `webhook.queued`, then `job.done`.
4. Push again quickly. **Expect:** only the newest head gets a report; the older one is cancelled or superseded.
5. On the Check Run, click **Re-run**. **Expect:** a new analysis of the same head.
6. Uninstall the App from the sandbox. **Expect:** `installation.removed` in the log.
7. Compare the comment with `diffwatch analyze` on the same two commits, and record the PR link and the result in `docs/PROGRESS.md`.

## 10. Deploy the website

**Done (2026-12-09):** published with GitHub Pages from the Site workflow at https://tusharrr5.github.io/diffwatch/.

**Custom domain `diffwatch.tusharbhojwani.tech`: not yet.**
- It was set once, but the CNAME record never reached the domain's nameservers (`ns1`–`ns4.dns.host`, ClouDNS). Their zone serial stayed at `2026112605`.
- Setting a custom domain makes GitHub redirect the old URL to it, so the site was unreachable until the domain was removed again.

To switch without downtime, in this order:

1. **Verify the domain for your account first:** https://github.com/settings/pages → **Add a domain** → `tusharbhojwani.tech`, then add the TXT record it shows. Once verified, no other GitHub account can claim the subdomain while the next steps run.
2. **Add the DNS record** in the zone that `ns1.dns.host` serves:

   | Type | Host / name | Value / target | TTL |
   |---|---|---|---|
   | CNAME | `diffwatch` | `tusharrr5.github.io` | default (e.g. 3600) |

3. **Check that the domain's own nameserver has it** (not a cache):

   ```bash
   dig @ns1.dns.host +short CNAME diffwatch.tusharbhojwani.tech
   ```

   **Expect:** `tusharrr5.github.io.`. Don't go on until it prints this.

4. **Set the custom domain and redeploy:**

   ```bash
   gh api -X PUT repos/tusharrr5/diffwatch/pages -f cname=diffwatch.tusharbhojwani.tech && gh workflow run pages.yml --ref main
   ```

5. **When the certificate exists** (minutes to about an hour), enforce HTTPS:

   ```bash
   gh api -X PUT repos/tusharrr5/diffwatch/pages -F https_enforced=true
   ```

   Then check that https://diffwatch.tusharbhojwani.tech answers, and point the README and the repository website field at it.

**To redeploy** after changing `site/`: `gh workflow run pages.yml --ref main`.

**To preview locally:**

```bash
cd ~/Desktop/diff && node site/build.mjs && python3 -m http.server 8765 --bind 127.0.0.1 --directory site/dist
```

Then open http://127.0.0.1:8765.

## 11. Select and configure App hosting

Paid, so it is your decision; nothing has been provisioned. The requirements and commands are in `docs/DEPLOYMENT.md`:

- one Linux VM with 2 vCPU, 8 GB RAM and 20 GB disk;
- Docker with the Compose plugin;
- a domain;
- Caddy for free TLS.

Check current prices yourself: the guide quotes none. When the host is up:
- run `deploy/verify-container.sh` there (expect all `PASS`);
- `docker compose -f deploy/docker-compose.yml up -d --build`;
- `curl -fsS https://<domain>/healthz` → `{"ok":true}`.

## 12. Optional live AI provider verification

This costs API credits on your Anthropic account. Use a **public** repository only. Type the key into your own terminal; it is not echoed and not saved:

```bash
read -s ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
```

```bash
cd ~/Desktop/diff && node dist/cli.js analyze --repo bench/repos/heldout3/gcanti__io-ts --base bdaf804 --head 9103e88 --explain --repo-public
```

This is `gcanti/io-ts`, a public repository, at a commit pair from the benchmark: one breaking finding (`Integer`). `bench/repos/` is local and git-ignored; if it is missing, `git clone --no-checkout https://github.com/gcanti/io-ts.git bench/repos/heldout3/gcanti__io-ts` gets it. Without a key, the same command was checked on 2026-12-09: it prints "nothing sent to an AI provider" and the report's own wording.

**Expect:**
- a section "In plain words" at the end, whose lines are marked `(AI)`;
- no `--explain:` warning on stderr.

If a line has no `(AI)` mark, the model's sentence failed the grounding check and the report's wording was used instead ("N AI sentence(s) were replaced"). That is correct behaviour; note how many. Then:

```bash
unset ANTHROPIC_API_KEY
```

## 13. Complete the mandatory personal study checkpoint

From CLAUDE.md:
- work through the core exercises in `docs/DEVELOPER_GUIDE.md`;
- explain back the contract comparison, the import graph walk and the entry-point mapping;
- rewrite their key functions yourself.

Exercises can be prepared and answers reviewed for you, but nobody else writes the answers or marks the checkpoint done. **You** mark it in `docs/PROGRESS.md`, with the date.

## 14. Approve the final release

Only after step 13, and with steps 1–4 done or explicitly waived by you. Say, in your own words, which of these to do:

- **Release candidate:**
  - version `0.2.0-rc.1` in `package.json`;
  - the CHANGELOG's "Unreleased" becomes `0.2.0-rc.1`;
  - tag `v0.2.0-rc.1`, pushed;
  - a GitHub **pre-release** with the notes.
  - `@v0` users are not affected.
- **Release:** the same with `0.2.0`, then **move the `v0` tag** to it. That is a tag move, the one irreversible-looking step. `@v0` users get it on their next run.
- **Announcement:** the drafts are not written yet; they come after the release decision.

Why 0.2.0: before 1.0 a minor version may change the report format (CHANGELOG). This release adds features (the App, `--risk`, `--explain`, usage labels) and changes the report's wording and labels, with no existing CLI flag or Action input changed (the Action gains two optional inputs).
