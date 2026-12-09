# Technical demonstration (about 5 minutes)

Every command here was run on 2026-12-09. Each output comes from the reproducible fixture repo: its commit SHAs are identical on every machine.

## Setup (before the demo)

```bash
cd diffwatch && pnpm install --frozen-lockfile && pnpm build
```

```bash
bash fixtures/build-fixture.sh /tmp/diffwatch-demo
```

## 1. The problem (30 s)

```bash
git -C /tmp/diffwatch-demo diff base return-type
```

**Say:** "`add` changes its return type from `number` to `string`. The diff is two lines. The damage is in files the diff doesn't show."

## 2. A breaking change, with evidence (90 s)

```bash
pnpm diffwatch analyze --repo /tmp/diffwatch-demo --base base --head return-type
```

**Point at, in the output:**
- `BREAKING: src/lib/math.ts#add`, with the before and after signatures, and "return type changed from `number` to `string`";
- **Affected files:** `src/services/cart.ts`, reached through the path alias `@lib/math`;
- **Tests to run:** `test/math.test.ts` first (it imports `add`), then `test/cart.test.ts` (distance 2);
- every line has a `via:` path. **Say:** "Nothing here is a guess. Each claim names the import that proves it."

## 3. A change that is safe (45 s)

```bash
pnpm diffwatch analyze --repo /tmp/diffwatch-demo --base base --head optional-param
```

**Say:** "An optional parameter was added: non-breaking, because existing callers still type-check. The test is still found, through the barrel file `src/lib/index.ts`."

## 4. Determinism and blind spots (45 s)

```bash
pnpm diffwatch analyze --repo /tmp/diffwatch-demo --base base --head return-type --json | shasum
```

Run it twice: the same hash. **Say:**
- "No network and no model in the analysis, and it never runs the repository's code. Same input, same output."
- "Dynamic imports with computed paths and non-JS files are listed as *untraced*, not silently ignored."

## 5. Risk, labelled honestly (30 s)

```bash
pnpm diffwatch analyze --repo /tmp/diffwatch-demo --base base --head rename-export --risk
```

**Say:** "A weighted count of signals, shown apart from the contract breaks. It ranked later-fixed changes with AUC 0.78 on 277 zod and hono changes. It is a ranking, not a probability, and 'low' never means safe."

## 6. On GitHub (45 s)

Show this repository's own PR #2 comment (README image), a real comment of the released Action. Then show the website's recorded reports at https://tusharrr5.github.io/diffwatch/, or preview them locally:

```bash
node site/build.mjs && python3 -m http.server 8765 --bind 127.0.0.1 --directory site/dist
```

**Say:** "The self-hosted GitHub App reads pull requests through the API, in resource-limited child processes. It is tested locally against a simulated GitHub. It has not run on real GitHub traffic yet."

## 7. How it was measured (30 s)

**Say:**
- "On six repositories it had never seen, the list of files using a changed export had precision 0.978 and recall 0.982. But only 37.6% of the claims could be checked by the independent oracle: cross-package imports couldn't be."
- "On 300 injected single-function edits, the contract severity was right 300 times. That covers simple function edits, not every kind of change."

## Sources

Commands: run on the fixture at `fixtures/build-fixture.sh`. Numbers: `docs/BENCHMARK_RESULTS.md` (heldout3, Q3b, Q6).
