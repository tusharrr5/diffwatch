// Q2 of docs/BENCHMARK_METHODOLOGY.md: how file-level dependency tools answer the consumer question.
// Takes: bench/results/consumers-<set><RESULT_SUFFIX>.json (from bench/consumers.mjs). Returns: bench/results/filelevel-<set><RESULT_SUFFIX>.json.
// For each scored finding, madge's and dependency-cruiser's answer is "the files that import the origin file";
// both are scored against the same oracle set (TP + FN of the consumers run). Neither runs the repo's code.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadSet } from './sets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const tools = createRequire(join(HERE, 'tools', 'package.json'));
const madge = tools('madge');
// dependency-cruiser is ESM-only with an `exports` map, so `require.resolve` can't find it: read the map.
const cruiserDir = join(HERE, 'tools', 'node_modules', 'dependency-cruiser');
const cruiserEntry = JSON.parse(readFileSync(join(cruiserDir, 'package.json'), 'utf8')).exports['.'];
const { cruise } = await import(pathToFileURL(join(cruiserDir, typeof cruiserEntry === 'string' ? cruiserEntry : cruiserEntry.import ?? cruiserEntry.default)).href);
const ts = (await import('typescript')).default; // the root devDependency, as in the oracle
const EXTENSIONS = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'];

/** Writes the commit's tree to a new folder. `git archive` runs no hook, install or script. */
function exportTree(repo, sha) {
  // The real path: on macOS tmpdir() is a symlink (/var -> /private/var), and dependency-cruiser
  // then reports `resolved` paths that climb across it, so they match no module.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'diffwatch-bench-')));
  const tar = execFileSync('git', ['-C', repo, 'archive', '--format=tar', sha], { maxBuffer: 2 ** 31 });
  execFileSync('tar', ['-x', '-C', dir], { input: tar, maxBuffer: 2 ** 31 });
  return dir;
}

/** Root tsconfig `compilerOptions` only, `extends` not followed: the same as DiffWatch and the oracle. */
function rootCompilerOptions(dir) {
  try {
    const text = readFileSync(join(dir, 'tsconfig.json'), 'utf8');
    return ts.parseConfigFileTextToJson('tsconfig.json', text).config?.compilerOptions ?? {};
  } catch {
    return {};
  }
}

function invert(edges) {
  const importers = new Map();
  for (const [from, tos] of edges) {
    for (const to of tos) {
      if (to === from) continue;
      if (!importers.has(to)) importers.set(to, new Set());
      importers.get(to).add(from);
    }
  }
  return importers;
}

async function madgeImporters(dir, compilerOptions) {
  const result = await madge(dir, {
    fileExtensions: EXTENSIONS,
    excludeRegExp: [/(^|\/)node_modules\//],
    tsConfig: { compilerOptions },
    includeNpm: false,
  });
  return invert(Object.entries(result.obj()));
}

async function cruiserImporters(dir, compilerOptions) {
  const parsed = ts.parseJsonConfigFileContent({ compilerOptions }, ts.sys, dir);
  const previous = process.cwd();
  process.chdir(dir); // dependency-cruiser reports paths relative to the working directory
  try {
    const { output } = await cruise(
      ['.'],
      {
        exclude: { path: 'node_modules' },
        doNotFollow: { path: 'node_modules' },
        tsPreCompilationDeps: true,
        tsConfig: { fileName: join(dir, 'tsconfig.json') },
      },
      {},
      { tsConfig: parsed },
    );
    return invert(output.modules.map((m) => [m.source, m.dependencies.filter((d) => !d.couldNotResolve && !d.coreModule).map((d) => d.resolved)]));
  } finally {
    process.chdir(previous);
  }
}

function score(answer, truth) {
  const tp = [...answer].filter((f) => truth.has(f)).length;
  return { tp, fp: answer.size - tp, fn: truth.size - tp };
}

function add(total, s) {
  total.tp += s.tp; total.fp += s.fp; total.fn += s.fn;
}

function ratios(t) {
  return { ...t, precision: t.tp + t.fp === 0 ? null : t.tp / (t.tp + t.fp), recall: t.tp + t.fn === 0 ? null : t.tp / (t.tp + t.fn) };
}

const setName = process.argv[2];
const SUFFIX = process.env.RESULT_SUFFIX ?? '';
const consumers = JSON.parse(readFileSync(join(HERE, 'results', `consumers-${setName}${SUFFIX}.json`), 'utf8'));
const sets = loadSet(setName);
const out = { set: setName, madge: tools('madge/package.json').version, dependencyCruiser: JSON.parse(readFileSync(join(cruiserDir, 'package.json'), 'utf8')).version, repos: [] };
let unjudged = 0;
const all = { diffwatch: { tp: 0, fp: 0, fn: 0 }, madge: { tp: 0, fp: 0, fn: 0 }, cruiser: { tp: 0, fp: 0, fn: 0 } };

for (const repoResult of consumers.repos) {
  const repo = join(HERE, sets.find((s) => s.name === repoResult.name).path);
  const totals = { diffwatch: { tp: 0, fp: 0, fn: 0 }, madge: { tp: 0, fp: 0, fn: 0 }, cruiser: { tp: 0, fp: 0, fn: 0 } };
  const commits = [];
  for (const c of repoResult.commits) {
    const dir = exportTree(repo, c.parent);
    try {
      const options = rootCompilerOptions(dir);
      const started = Date.now();
      const byMadge = await madgeImporters(dir, options);
      const madgeSeconds = (Date.now() - started) / 1000;
      const byCruiser = await cruiserImporters(dir, options);
      const cruiserSeconds = (Date.now() - started) / 1000 - madgeSeconds;
      for (const f of c.scored) {
        if (f.error !== undefined) continue;
        const origin = f.id.slice(0, f.id.lastIndexOf('#'));
        const truth = new Set([...f.tp, ...f.fn]);
        // As in Q1: DiffWatch claims the oracle can't follow are neither TP nor FP; counted apart.
        add(totals.diffwatch, { tp: f.tp.length, fp: f.fp.length, fn: f.fn.length });
        unjudged += f.unresolvable.length;
        add(totals.madge, score(byMadge.get(origin) ?? new Set(), truth));
        add(totals.cruiser, score(byCruiser.get(origin) ?? new Set(), truth));
      }
      commits.push({ commit: c.commit, madgeSeconds, cruiserSeconds: Math.round(cruiserSeconds * 10) / 10 });
      console.error(`${repoResult.name} ${c.commit.slice(0, 7)}: madge ${madgeSeconds}s, cruiser ${cruiserSeconds.toFixed(1)}s`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  for (const k of Object.keys(all)) add(all[k], totals[k]);
  out.repos.push({ name: repoResult.name, commits, diffwatch: ratios(totals.diffwatch), madge: ratios(totals.madge), cruiser: ratios(totals.cruiser) });
}
out.diffwatchUnjudged = unjudged;
out.totals = { diffwatch: ratios(all.diffwatch), madge: ratios(all.madge), cruiser: ratios(all.cruiser) };
writeFileSync(join(HERE, 'results', `filelevel-${setName}${SUFFIX}.json`), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out.totals, null, 1));
