#!/usr/bin/env bash
# Builds the App image and checks the container the way production will run it (docs/DEPLOYMENT.md).
# Takes: a running Docker daemon. Uses a throwaway key and webhook secret made here, and points the
# GitHub API at a local port inside the container (closed, or a server that never answers), so
# nothing is sent anywhere. Prints PASS/FAIL per check; exit 1 on any FAIL.
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE=diffwatch-app:verify
NAME=diffwatch-verify
VOLUME=diffwatch-verify-data
PORT=3999
# Under $HOME: Colima and Docker Desktop share the home folder with their VM by default, not /var/folders.
mkdir -p "$HOME/.cache"
newwork() { mktemp -d "$HOME/.cache/diffwatch-verify.XXXXXX"; }
WORK=$(newwork)
failures=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; failures=$((failures + 1)); }
check() { if eval "$2" >/dev/null 2>&1; then pass "$1"; else fail "$1"; fi; }
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; docker volume rm "$VOLUME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
cleanup; WORK=$(newwork)

docker info >/dev/null 2>&1 || { echo "Docker is not running. See docs/RELEASE_CHECKLIST.md, step 5."; exit 2; }

echo "== build"
docker build -f deploy/Dockerfile -t "$IMAGE" . >"$WORK/build.log" 2>&1 && pass "image builds" || { fail "image builds (see $WORK/build.log)"; tail -30 "$WORK/build.log"; exit 1; }

openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$WORK/key.pem" 2>/dev/null
chmod 644 "$WORK/key.pem"   # readable by the container's unprivileged user; a throwaway key
SECRET=$(openssl rand -hex 32)

run() {
  docker run -d --name "$NAME" \
    --memory 6g --memory-swap 6g --pids-limit 256 --cpus 2 \
    --read-only --tmpfs /tmp:size=256m --cap-drop ALL --security-opt no-new-privileges:true \
    -e DIFFWATCH_APP_ID=1 -e DIFFWATCH_WEBHOOK_SECRET="$SECRET" \
    -e DIFFWATCH_APP_PRIVATE_KEY_PATH=/run/secrets/github_app_key \
    -e DIFFWATCH_GITHUB_API_URL=http://127.0.0.1:8999 \
    -v "$WORK/key.pem:/run/secrets/github_app_key:ro" -v "$VOLUME:/data" \
    -p "127.0.0.1:$PORT:3000" "$IMAGE" >/dev/null
  for _ in $(seq 1 30); do curl -fsS "http://127.0.0.1:$PORT/readyz" >/dev/null 2>&1 && return 0; sleep 1; done
  return 1
}

echo "== start"
run && pass "container starts and /readyz answers within 30 s" || { fail "container start"; docker logs "$NAME" | tail -20; exit 1; }
check "/healthz answers 200" "curl -fsS http://127.0.0.1:$PORT/healthz"
check "runs as a non-root user" "[ \"\$(docker exec $NAME id -u)\" != 0 ]"
check "root filesystem is read-only" "! docker exec $NAME sh -c 'touch /app/x'"
check "/data is writable by the App" "docker exec $NAME sh -c 'touch /data/.probe && rm /data/.probe'"
check "memory limit 6 GiB, no swap" "[ \"\$(docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}}' $NAME)\" = '6442450944 6442450944' ]"
check "pids limit 256, 2 CPUs" "[ \"\$(docker inspect -f '{{.HostConfig.PidsLimit}} {{.HostConfig.NanoCpus}}' $NAME)\" = '256 2000000000' ]"
check "all capabilities dropped" "docker inspect -f '{{.HostConfig.CapDrop}}' $NAME | grep -q ALL"
# What the kernel enforces, read inside the container (cgroup v2), not only what Docker was asked for.
check "kernel memory limit 6 GiB, no swap (cgroup)" "[ \"\$(docker exec $NAME cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.swap.max | tr '\n' ' ')\" = '6442450944 0 ' ]"
check "kernel CPU limit 2 CPUs, pids 256 (cgroup)" "[ \"\$(docker exec $NAME cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/pids.max | tr '\n' ' ')\" = '200000 100000 256 ' ]"
# Enforcement, in a throwaway container: over its memory limit, the kernel kills the process (137).
oom=$(docker run --rm --memory 256m --memory-swap 256m --entrypoint node "$IMAGE" -e "const k=[];for(;;)k.push(Buffer.alloc(16*1024*1024,1))" >/dev/null 2>&1; echo $?)
[ "$oom" = 137 ] && pass "a process over the memory limit is killed by the kernel (exit 137)" || fail "memory limit enforced (exit $oom, expected 137)"

echo "== the analysis inside the image (production dependencies only)"
bash fixtures/build-fixture.sh "$WORK/fixture" >/dev/null 2>&1
# Copied into the container's /tmp first: there the files belong to its own user, as the App's stores do.
in_image() { docker run --rm --read-only --tmpfs /tmp:size=256m --cap-drop ALL -v "$WORK/fixture:/fixture:ro" --entrypoint sh "$IMAGE" -c "cp -r /fixture /tmp/r && $1"; }
in_image "node dist/cli.js analyze --repo /tmp/r --base base --head return-type --json" >"$WORK/cli.json" 2>"$WORK/cli.err" || true
check "the CLI in the image gives exactly the expected report (fixtures/expected/return-type.json)" "node -e \"const a=JSON.parse(require('fs').readFileSync('$WORK/cli.json','utf8')),b=JSON.parse(require('fs').readFileSync('fixtures/expected/return-type.json','utf8'));process.exit(require('util').isDeepStrictEqual(a,b)?0:1)\""
in_image "node --input-type=module -e \"const {runAnalysis}=await import('/app/dist/app/runner.js');const r=await runAnalysis({repo:'/tmp/r',base:'base',head:'return-type'},{timeoutMs:120000,maxHeapMb:512,maxRssMb:2048});console.log(JSON.stringify(r.summary))\"" >"$WORK/child.json" 2>"$WORK/child.err" || true
check "the App's analysis child process runs in the image and reports 1 breaking" "grep -q '\"breaking\":1' $WORK/child.json"
check "the snapshot child is in the image" "docker run --rm --entrypoint test $IMAGE -f /app/dist/app/snapshotChild.js"

echo "== webhooks"
sign() { printf 'sha256=%s' "$(printf '%s' "$1" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')"; }
post() { curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/webhook" -H 'content-type: application/json' -H "x-github-event: $1" -H "x-github-delivery: $2" "${@:4}" --data-binary "$3"; }
PING='{"zen":"verify","hook_id":1}'
check "a signed ping is accepted" "[ \"\$(post ping d-1 '$PING' -H 'x-hub-signature-256: $(sign "$PING")')\" = 200 ]"
check "an unsigned webhook is refused (401)" "[ \"\$(post ping d-2 '$PING')\" = 401 ]"
check "a wrongly signed webhook is refused (401)" "[ \"\$(post ping d-3 '$PING' -H 'x-hub-signature-256: sha256=00')\" = 401 ]"
SHA_A=1111111111111111111111111111111111111111
SHA_B=2222222222222222222222222222222222222222
PR="{\"action\":\"opened\",\"installation\":{\"id\":42},\"repository\":{\"id\":7,\"full_name\":\"example/repo\"},\"pull_request\":{\"number\":1,\"base\":{\"sha\":\"$SHA_A\"},\"head\":{\"sha\":\"$SHA_B\"}}}"
code=$(post pull_request d-4 "$PR" -H "x-hub-signature-256: $(sign "$PR")")
[ "$code" = 202 ] || [ "$code" = 200 ] && pass "a signed pull_request event is queued ($code)" || fail "pull_request event queued (got $code)"
code=$(post pull_request d-4 "$PR" -H "x-hub-signature-256: $(sign "$PR")")
check "a replayed delivery id creates no second job" "[ \"\$(docker exec $NAME node -e \"const {DatabaseSync}=require('node:sqlite');console.log(new DatabaseSync('/data/diffwatch.sqlite').prepare('select count(*) n from jobs').get().n)\" 2>/dev/null)\" = 1 ]"

echo "== persistence, restart and shutdown"
check "SQLite database is on the volume" "docker exec $NAME test -s /data/diffwatch.sqlite"
start=$(date +%s)
docker stop -t 30 "$NAME" >/dev/null
elapsed=$(( $(date +%s) - start ))
check "SIGTERM stops it cleanly (exit code 0) in ${elapsed}s" "[ \"\$(docker inspect -f '{{.State.ExitCode}}' $NAME)\" = 0 ]"
check "the log records the stop" "docker logs $NAME 2>&1 | grep -q app.stopped"
docker start "$NAME" >/dev/null
for _ in $(seq 1 30); do curl -fsS "http://127.0.0.1:$PORT/readyz" >/dev/null 2>&1 && break; sleep 1; done
check "after a restart it is ready again" "curl -fsS http://127.0.0.1:$PORT/readyz"
check "the job survived the restart" "[ \"\$(docker exec $NAME node -e \"const {DatabaseSync}=require('node:sqlite');console.log(new DatabaseSync('/data/diffwatch.sqlite').prepare('select count(*) n from jobs').get().n)\" 2>/dev/null)\" = 1 ]"
check "the job's state after a restart is not stuck as running past its lease" "docker exec $NAME node -e \"const {DatabaseSync}=require('node:sqlite');const j=new DatabaseSync('/data/diffwatch.sqlite').prepare('select state, lease_until from jobs').get();process.exit(j.state==='running'&&j.lease_until<Date.now()-60000?1:0)\""

echo "== a job interrupted by a crash is recovered"
# A GitHub that never answers, inside the container, so the next job stays running; then SIGKILL.
docker exec -d "$NAME" node -e "require('node:http').createServer(() => {}).listen(8999, '127.0.0.1')"
sleep 1
PR2="{\"action\":\"opened\",\"installation\":{\"id\":42},\"repository\":{\"id\":7,\"full_name\":\"example/repo\"},\"pull_request\":{\"number\":2,\"base\":{\"sha\":\"$SHA_A\"},\"head\":{\"sha\":\"$SHA_B\"}}}"
post pull_request d-5 "$PR2" -H "x-hub-signature-256: $(sign "$PR2")" >/dev/null
running=0
for _ in $(seq 1 20); do
  n=$(docker exec "$NAME" node -e "const {DatabaseSync}=require('node:sqlite');console.log(new DatabaseSync('/data/diffwatch.sqlite').prepare(\"select count(*) n from jobs where pr = 2 and state = 'running'\").get().n)" 2>/dev/null || echo 0)
  [ "$n" = 1 ] && { running=1; break; }; sleep 0.5
done
[ "$running" = 1 ] && pass "the job is running when the container is killed" || fail "the job reached 'running' before the kill"
docker kill "$NAME" >/dev/null
docker start "$NAME" >/dev/null
for _ in $(seq 1 30); do curl -fsS "http://127.0.0.1:$PORT/readyz" >/dev/null 2>&1 && break; sleep 1; done
check "after SIGKILL and a restart, the running job is requeued at startup" "docker logs $NAME 2>&1 | grep 'worker.recovered' | tail -1 | grep -q '\"requeued\":1'"

echo "== hygiene"
sleep 3
check "no temporary files left in /tmp" "[ -z \"\$(docker exec $NAME sh -c 'ls -A /tmp')\" ]"
check "the log never contains the webhook secret" "! docker logs $NAME 2>&1 | grep -q $SECRET"
check "the log never contains the private key" "! docker logs $NAME 2>&1 | grep -q 'PRIVATE KEY'"

echo
if [ "$failures" -eq 0 ]; then echo "All container checks passed."; else echo "$failures check(s) failed."; docker logs "$NAME" 2>&1 | tail -30; exit 1; fi
