// Fresh held-out sets (heldout2, heldout3): which registered candidates are eligible, by a mechanical
// rule fixed before any DiffWatch run on them (docs/BENCHMARK_METHODOLOGY.md, "Fresh held-out set").
// Takes: the set name (default heldout2); clones missing candidates into bench/repos/<set>/, no checkout.
// Returns: bench/results/<set>-eligibility.json and the chosen repos, in candidate order.
// Never runs DiffWatch or the repos' code: only git metadata and file names are read.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCodeFile, isTestFile } from '../dist/git/categorize.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SET = process.argv[2] ?? 'heldout2';
const registration = JSON.parse(readFileSync(posix.join(HERE, `${SET}.json`), 'utf8'));
// heldout2 lists candidates; heldout3 groups them by category, `perCategory` chosen from each.
const groups = registration.categories ?? { all: registration.candidates };
const git = (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 2 ** 30 });

mkdirSync(posix.join(HERE, 'repos', SET), { recursive: true });
const rows = [];
for (const [category, names] of Object.entries(groups)) for (const name of names) {
  const dir = posix.join(HERE, 'repos', SET, name.replace('/', '__'));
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
  rows.push({ repo: name, category, tip, ...checks, eligible });
  console.log(`${name}: ${eligible ? 'eligible' : 'not eligible'} ${JSON.stringify(checks)}`);
}
const chosen = registration.categories === undefined
  ? rows.filter((r) => r.eligible).slice(0, registration.repos).map((r) => r.repo)
  : Object.keys(groups).flatMap((c) => rows.filter((r) => r.category === c && r.eligible).slice(0, registration.perCategory).map((r) => r.repo));
mkdirSync(posix.join(HERE, 'results'), { recursive: true });
writeFileSync(posix.join(HERE, 'results', `${SET}-eligibility.json`), JSON.stringify({ rule: registration.eligibility, rows, chosen }, null, 2) + '\n');
console.log('chosen:', chosen.join(', '));
