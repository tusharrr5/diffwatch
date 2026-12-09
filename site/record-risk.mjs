// Records a risk assessment for each gallery entry, so the site can show real examples (Phase 4).
// Takes: site/gallery.json and the clones in bench/repos/heldout3. Writes: site/risk.json.
// Runs the built CLI with --risk on each recorded commit pair: git reads only, history before the base.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CLI = process.env.DIFFWATCH_CLI ?? resolve('dist/cli.js');
const gallery = JSON.parse(readFileSync('site/gallery.json', 'utf8'));
const build = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
const entries = [];
for (const entry of gallery.entries) {
  const dir = resolve('bench/repos/heldout3', entry.repo.replace('/', '__'));
  let stdout;
  try {
    stdout = execFileSync('node', [CLI, 'analyze', '--repo', dir, '--base', entry.parent, '--head', entry.commit, '--json', '--risk'], { encoding: 'utf8', maxBuffer: 2 ** 28 });
  } catch (error) {
    // Exit code 3 = incomplete report: still a report, and its risk is "unknown" by design.
    if (error.status !== 3) throw error;
    stdout = error.stdout;
  }
  entries.push({ id: entry.id, risk: JSON.parse(stdout).risk });
  console.log(entry.id, entries.at(-1).risk.level);
}
writeFileSync('site/risk.json', `${JSON.stringify({ build, entries }, null, 2)}\n`);
