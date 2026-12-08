// Fresh held-out set (heldout2): which registered candidates are eligible, by a mechanical rule
// fixed before any DiffWatch run on them (docs/BENCHMARK_METHODOLOGY.md, "Fresh held-out set").
// Takes: nothing (clones missing candidates into bench/repos/heldout2/, no checkout).
// Returns: bench/results/heldout2-eligibility.json and the chosen repos, in candidate order.
// Never runs DiffWatch or the repos' code: only git metadata and file names are read.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCodeFile, isTestFile } from '../dist/git/categorize.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const registration = JSON.parse(readFileSync(posix.join(HERE, 'heldout2.json'), 'utf8'));
const git = (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 2 ** 30 });

mkdirSync(posix.join(HERE, 'repos', 'heldout2'), { recursive: true });
const rows = [];
for (const name of registration.candidates) {
  const dir = posix.join(HERE, 'repos', 'heldout2', name.replace('/', '__'));
  if (!existsSync(dir)) {
    // Full history: commit selection walks back from the default branch.
    execFileSync('git', ['clone', '--quiet', '--no-checkout', `https://github.com/${name}.git`, dir], { stdio: 'inherit' });
  }
  const tip = git(dir, ['rev-parse', 'origin/HEAD']).trim();
  const files = git(dir, ['ls-tree', '-r', '--name-only', tip]).split('\n').filter((p) => p && !p.split('/').includes('node_modules'));
  const code = files.filter(isCodeFile);
  const ts = code.filter((p) => /\.(ts|tsx|mts|cts)$/.test(p) && !p.endsWith('.d.ts'));
  const checks = {
    rootTsconfig: files.includes('tsconfig.json'),
    tsShare: code.length === 0 ? 0 : Math.round((ts.length / code.length) * 1000) / 1000,
    testFiles: code.filter(isTestFile).length,
  };
  const eligible = checks.rootTsconfig && checks.tsShare >= registration.eligibility.minTsShare && checks.testFiles >= registration.eligibility.minTestFiles;
  rows.push({ repo: name, tip, ...checks, eligible });
  console.log(`${name}: ${eligible ? 'eligible' : 'not eligible'} ${JSON.stringify(checks)}`);
}
const chosen = rows.filter((r) => r.eligible).slice(0, registration.repos).map((r) => r.repo);
mkdirSync(posix.join(HERE, 'results'), { recursive: true });
writeFileSync(posix.join(HERE, 'results', 'heldout2-eligibility.json'), JSON.stringify({ rule: registration.eligibility, rows, chosen }, null, 2) + '\n');
console.log('chosen:', chosen.join(', '));
