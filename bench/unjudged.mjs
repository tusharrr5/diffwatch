// Why the oracle can't judge some DiffWatch claims (BENCHMARK_METHODOLOGY.md, "Not judgeable").
// Takes: a consumers-<set><suffix>.json result and the build that produced it (DIFFWATCH_CLI).
// Returns: bench/results/unjudged-<set><suffix>.json, counts of unjudged claims by the cause of the
// first import step the oracle can't resolve. Uses the oracle's own resolver (same ORACLE_TIER), so
// the two can't disagree about which steps resolve.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { buildOracle } from './consumers.mjs';
import { loadSet } from './sets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const [setName, suffix = ''] = process.argv.slice(2);
const CLI = process.env.DIFFWATCH_CLI ?? posix.join(HERE, '..', 'dist', 'cli.js');
const results = JSON.parse(readFileSync(posix.join(HERE, 'results', `consumers-${setName}${suffix}.json`), 'utf8'));
const sets = loadSet(setName);

const git = (repo, args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 2 ** 30 });
const show = (repo, sha, path) => { try { return git(repo, ['show', `${sha}:${path}`]); } catch { return undefined; } };

/** Workspace packages at `sha`: name -> folder, with the fields resolution depends on. */
function workspacePackages(repo, sha) {
  const packages = new Map();
  for (const path of git(repo, ['ls-tree', '-r', '--name-only', sha]).split('\n')) {
    if (!path.endsWith('package.json') || path.includes('node_modules')) continue;
    try {
      const json = JSON.parse(show(repo, sha, path));
      if (typeof json.name === 'string') packages.set(json.name, { dir: posix.dirname(path), exports: json.exports !== undefined, types: json.types ?? json.typings, main: json.main });
    } catch { /* not JSON: skip */ }
  }
  return packages;
}

/**
 * Why `specifier` (written in a file of the repo) doesn't resolve for the oracle:
 * - workspace-package: a bare name of a package in this repo whose entry points (`exports`, `types`,
 *   `main`) only name build output, which isn't in git ...-exports when it has an `exports` map
 * - tsconfig-paths-elsewhere: a `paths` alias not in the root tsconfig (in an `extends`d or nested one)
 * - relative-unresolved: a relative path that doesn't resolve (generated file, unusual extension)
 * - other
 */
function cause(specifier, packages, rootPaths) {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return 'relative-unresolved';
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  const pkg = packages.get(name);
  if (pkg !== undefined) {
    const sub = specifier.length > name.length ? 'subpath' : 'root';
    return `workspace-package-${sub}${pkg.exports ? '-with-exports' : ''}`;
  }
  if (rootPaths.some((pattern) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace('*', '.*')}$`).test(specifier))) return 'root-paths-alias-unresolved';
  return 'tsconfig-paths-elsewhere-or-external';
}

function rootOptions(repo, sha) {
  const text = show(repo, sha, 'tsconfig.json');
  const json = text === undefined ? {} : ts.parseConfigFileTextToJson('tsconfig.json', text).config ?? {};
  const options = ts.convertCompilerOptionsFromJson(json.compilerOptions ?? {}, '/repo').options;
  return {
    options: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, ...options, allowJs: true, noEmit: true, pathsBasePath: '/repo' },
    paths: Object.keys(json.compilerOptions?.paths ?? {}),
    extendsSomething: json.extends !== undefined,
  };
}

const out = { set: setName, suffix, cli: CLI, oracleTier: process.env.ORACLE_TIER ?? 'strict', repos: [] };
for (const repoResult of results.repos) {
  const repo = posix.join(HERE, sets.find((s) => s.name === repoResult.name).path);
  const counts = {};
  const examples = {};
  for (const commit of repoResult.commits) {
    const unjudged = commit.scored.filter((s) => s.unresolvable?.length > 0);
    if (unjudged.length === 0) continue;
    const r = spawnSync('node', [CLI, 'analyze', '--repo', repo, '--base', commit.parent, '--head', commit.commit, '--json'], { encoding: 'utf8', maxBuffer: 2 ** 30 });
    const report = JSON.parse(r.stdout);
    const packages = workspacePackages(repo, commit.parent);
    const { paths, extendsSomething } = rootOptions(repo, commit.parent);
    const oracle = buildOracle(repo, commit.parent);
    for (const s of unjudged) {
      const finding = report.findings.find((f) => f.id === s.id);
      for (const file of s.unresolvable) {
        const claim = finding?.consumers.find((c) => c.file === file) ?? finding?.tests.find((t) => t.file === file);
        const step = claim?.path.find((p) => p.specifier !== undefined && !oracle.resolves(p.file, p.specifier));
        const label = step === undefined ? 'path-not-found' : cause(step.specifier, packages, paths);
        counts[label] = (counts[label] ?? 0) + 1;
        examples[label] ??= { commit: commit.commit.slice(0, 7), finding: s.id, file, specifier: step?.specifier ?? null, from: step?.file ?? null };
      }
    }
    out.extendsSomething = extendsSomething;
  }
  out.repos.push({ name: repoResult.name, counts, examples });
  console.log(repoResult.name, JSON.stringify(counts));
}
writeFileSync(posix.join(HERE, 'results', `unjudged-${setName}${suffix}.json`), JSON.stringify(out, null, 2) + '\n');
