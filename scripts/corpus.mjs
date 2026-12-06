#!/usr/bin/env node
// Runs `diffwatch surface` on every repo in bench/corpus.json and prints a Markdown table (decision #48).
// Takes: nothing (clones missing repos into bench/repos/corpus/, depth 1, no checkout; needs `pnpm build`).
// Prints: one row per published package, then the failures. Never installs or runs the repos' code.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const corpus = JSON.parse(readFileSync(resolve(root, 'bench/corpus.json'), 'utf8'));
const results = [];

for (const { repo, style } of corpus.repos) {
  const dir = resolve(root, 'bench/repos/corpus', repo.replace('/', '__'));
  if (!existsSync(dir)) {
    execFileSync('git', ['clone', '--quiet', '--depth', '1', '--no-checkout', `https://github.com/${repo}.git`, dir], { stdio: 'inherit' });
  }
  const started = Date.now();
  let report;
  try {
    const json = execFileSync('node', [resolve(root, 'dist/cli.js'), 'surface', '--repo', dir, '--json'], { maxBuffer: 1 << 28, encoding: 'utf8' });
    report = JSON.parse(json);
  } catch (error) {
    results.push({ repo, style, error: String(error.stderr ?? error.message).trim().split('\n')[0] });
    continue;
  }
  results.push({ repo, style, sha: report.sha.slice(0, 8), seconds: (Date.now() - started) / 1000, packages: report.packages });
}

writeFileSync(resolve(root, 'bench/repos/corpus-results.json'), `${JSON.stringify(results, null, 2)}\n`);

// Only published packages count: private ones (apps, examples, test fixtures) are never imported by users.
// Neither do packages inside an examples/benchmarks-style folder: they are apps, even when not
// marked private (rule added after the second run; see docs/benchmark.md). They are listed, not hidden.
const NOT_LIBRARY_FOLDER = /(^|\/)(examples?|benchmarks?|playgrounds?|demos?|fixtures)\//;
const rows = ['| Repo | Style (expected) | SHA | Published packages | Subpaths | Unmapped | Public files | Time |', '|---|---|---|---|---|---|---|---|'];
const failures = [];
const skipped = [];
for (const result of results) {
  if (result.error) {
    rows.push(`| ${result.repo} | ${result.style} | | ERROR: ${result.error} | | | | |`);
    failures.push(`${result.repo}: DiffWatch failed: ${result.error}`);
    continue;
  }
  const notLibrary = result.packages.filter((pkg) => !pkg.private && NOT_LIBRARY_FOLDER.test(`${pkg.dir}/`));
  if (notLibrary.length > 0) skipped.push(`${result.repo}: ${notLibrary.map((pkg) => `\`${pkg.dir}\``).join(', ')}`);
  const published = result.packages.filter((pkg) => !pkg.private && !notLibrary.includes(pkg));
  const subpaths = published.reduce((sum, pkg) => sum + pkg.subpaths.length, 0);
  const unmapped = published.flatMap((pkg) => pkg.unmapped.map((subpath) => `${pkg.name ?? pkg.dir}:${subpath}`));
  const publicFiles = published.reduce((sum, pkg) => sum + pkg.publicFiles, 0);
  rows.push(`| ${result.repo} | ${result.style} | \`${result.sha}\` | ${published.length} | ${subpaths} | ${unmapped.length} | ${publicFiles} | ${result.seconds.toFixed(1)} s |`);
  if (published.length === 0) failures.push(`${result.repo}: no published package with entry points found`);
  for (const pkg of published) {
    if (pkg.unmapped.length > 0) failures.push(`${result.repo}: ${pkg.name ?? pkg.dir}: unmapped ${pkg.unmapped.map((s) => `\`${s}\``).join(', ')}`);
    if (pkg.unmapped.length === 0 && pkg.publicFiles === 0) failures.push(`${result.repo}: ${pkg.name ?? pkg.dir}: 0 public files`);
  }
}
console.log(rows.join('\n'));
console.log(`\nNot counted: example/benchmark apps that aren't marked private (${skipped.length} repos):`);
for (const line of skipped) console.log(`- ${line}`);
console.log(`\nFailures (${failures.length}):`);
for (const failure of failures) console.log(`- ${failure}`);
