// Flaky-test hunt: runs the full test suite N times in a row, never retrying, and keeps each run's
// record. Takes: N (default 10). Returns: test-results/repeat/run-<i>.json for every run and
// test-results/repeat/summary.json: per test that ever failed, how often and with which message,
// plus each run's wall time and the slowest tests (timing-sensitive tests show up there first).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const runs = Number(process.argv[2] ?? 10);
const dir = 'test-results/repeat';
mkdirSync(dir, { recursive: true });

const failures = new Map(); // "file > test" -> { count, messages }
const durations = new Map(); // "file > test" -> [ms per run]
const summary = { runs: [], failures: {}, slowest: [] };

for (let i = 1; i <= runs; i++) {
  const started = Date.now();
  const r = spawnSync('pnpm', ['-s', 'vitest', 'run'], { encoding: 'utf8', maxBuffer: 2 ** 28 });
  const seconds = (Date.now() - started) / 1000;
  const path = `${dir}/run-${i}.json`;
  renameSync('test-results/vitest.json', path);
  const report = JSON.parse(readFileSync(path, 'utf8'));
  for (const file of report.testResults) {
    const name = file.name.replace(`${process.cwd()}/`, '');
    // A file that fails to load has no assertion results; it still counts as a failure.
    if (file.status === 'failed' && file.assertionResults.length === 0) record(`${name} > (file failed to load)`, file.message);
    for (const t of file.assertionResults) {
      const key = `${name} > ${t.fullName}`;
      durations.set(key, [...(durations.get(key) ?? []), t.duration ?? 0]);
      if (t.status === 'failed') record(key, (t.failureMessages ?? []).join('\n').split('\n')[0]);
    }
  }
  summary.runs.push({ run: i, exitCode: r.status, seconds, failed: report.numFailedTests, passed: report.numPassedTests });
  console.log(`run ${i}/${runs}: exit ${r.status}, ${report.numFailedTests} failed, ${seconds.toFixed(0)} s`);
}

function record(key, message) {
  const f = failures.get(key) ?? { count: 0, messages: [] };
  f.count++;
  if (message && !f.messages.includes(message)) f.messages.push(message);
  failures.set(key, f);
}

summary.failures = Object.fromEntries(failures);
summary.slowest = [...durations]
  .map(([test, ms]) => ({ test, maxMs: Math.max(...ms), minMs: Math.min(...ms) }))
  .sort((a, b) => b.maxMs - a.maxMs)
  .slice(0, 15);
writeFileSync(`${dir}/summary.json`, JSON.stringify(summary, null, 2) + '\n');
console.log(failures.size === 0 ? 'no test failed in any run' : `${failures.size} test(s) failed at least once: see ${dir}/summary.json`);
