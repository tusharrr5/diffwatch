// Q1 of docs/BENCHMARK_METHODOLOGY.md: scores DiffWatch's consumer lists against an oracle.
// Takes: a set name (dev | heldout) from bench/consumer-sets.json. Returns: bench/results/consumers-<set>.json
// and a summary on stdout. The oracle is TypeScript's language service `findReferences` on the base
// commit; it shares only module resolution with DiffWatch, not the graph walk (see the methodology).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isCodeFile, isTestFile } from '../dist/git/categorize.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = '/repo'; // virtual folder the base files live in
const CLI = posix.join(HERE, '..', 'dist', 'cli.js');

// ---------------------------------------------------------------------------
// git helpers: read only, never check out
// ---------------------------------------------------------------------------

function git(repo, args, input) {
  return execFileSync('git', ['-C', repo, ...args], { input, maxBuffer: 2 ** 30, encoding: 'utf8' });
}

/** Reads many blobs in one `cat-file --batch` call. Returns path -> text. */
function readBlobs(repo, sha, paths) {
  const out = execFileSync('git', ['-C', repo, 'cat-file', '--batch'], {
    input: paths.map((p) => `${sha}:${p}`).join('\n') + '\n',
    maxBuffer: 2 ** 31,
  });
  const texts = new Map();
  let at = 0;
  for (const path of paths) {
    const headerEnd = out.indexOf(10, at);
    const header = out.subarray(at, headerEnd).toString();
    if (header.endsWith('missing')) {
      at = headerEnd + 1;
      continue;
    }
    const size = Number(header.split(' ')[2]);
    texts.set(path, out.subarray(headerEnd + 1, headerEnd + 1 + size).toString('utf8'));
    at = headerEnd + 1 + size + 1;
  }
  return texts;
}

// ---------------------------------------------------------------------------
// Selecting commits (fixed rule from the methodology)
// ---------------------------------------------------------------------------

function changesNonTestTs(repo, parent, commit) {
  const names = git(repo, ['diff', '--name-only', '--no-renames', parent, commit]).split('\n').filter(Boolean);
  return names.some((n) => /\.(ts|tsx)$/.test(n) && !n.endsWith('.d.ts') && !isTestFile(n) && !n.split('/').includes('node_modules'));
}

function runDiffWatch(repo, base, head) {
  const r = spawnSync('node', [CLI, 'analyze', '--repo', repo, '--base', base, '--head', head, '--json'], {
    maxBuffer: 2 ** 30,
    encoding: 'utf8',
  });
  if (r.status !== 0 && r.status !== 3) throw new Error(`diffwatch exit ${r.status}: ${r.stderr.slice(0, 300)}`);
  return JSON.parse(r.stdout);
}

function selectCommits(repo, cutoff, wanted, maxScan, log) {
  // The default branch as last fetched; a local checkout may lag behind it.
  let branch = 'HEAD';
  try { branch = git(repo, ['rev-parse', '--verify', '-q', 'origin/HEAD']).trim(); } catch { /* no remote HEAD: use HEAD */ }
  const tip = git(repo, ['rev-list', '-1', '--first-parent', `--before=${cutoff}T23:59:59Z`, branch]).trim();
  const history = git(repo, ['rev-list', '--first-parent', '--parents', tip]).trim().split('\n');
  const selected = [];
  let scanned = 0;
  for (const line of history) {
    if (selected.length === wanted || scanned === maxScan) break;
    const [commit, parent] = line.split(' ');
    if (parent === undefined) break; // root commit
    scanned++;
    if (!changesNonTestTs(repo, parent, commit)) continue;
    let report;
    try {
      report = runDiffWatch(repo, parent, commit);
    } catch (error) {
      log(`  ${commit.slice(0, 7)}: diffwatch failed, not selectable: ${error.message}`);
      continue;
    }
    if (report.findings.length === 0) continue;
    selected.push({ commit, parent, report });
    log(`  selected ${commit.slice(0, 7)} (${report.findings.length} findings)`);
  }
  return { tip, scanned, selected };
}

// ---------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------

/** Same compiler options as DiffWatch (root tsconfig, `extends` not followed): see the methodology. */
function compilerOptions(tsconfigText) {
  let options = {};
  if (tsconfigText !== undefined) {
    const json = ts.parseConfigFileTextToJson('tsconfig.json', tsconfigText).config;
    options = ts.convertCompilerOptionsFromJson(json?.compilerOptions ?? {}, ROOT).options;
  }
  return {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    ...options,
    allowJs: true,
    noEmit: true,
    pathsBasePath: ROOT,
  };
}

function buildOracle(repo, sha) {
  const files = git(repo, ['ls-tree', '-r', '--name-only', '-z', sha])
    .split('\0')
    .filter((p) => p && isCodeFile(p) && !p.split('/').includes('node_modules'));
  const texts = readBlobs(repo, sha, [...files, 'tsconfig.json']);
  const options = compilerOptions(texts.get('tsconfig.json'));
  const virtual = new Map(files.map((p) => [`${ROOT}/${p}`, texts.get(p) ?? '']));
  const folders = new Set();
  for (const p of virtual.keys()) {
    for (let d = posix.dirname(p); d !== '/' && !folders.has(d); d = posix.dirname(d)) folders.add(d);
  }
  const host = {
    getScriptFileNames: () => [...virtual.keys()],
    getScriptVersion: () => '1',
    getScriptSnapshot: (f) => {
      const text = virtual.get(f) ?? (f.startsWith(ROOT) ? undefined : ts.sys.readFile(f));
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => ROOT,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => virtual.has(f) || (!f.startsWith(ROOT) && ts.sys.fileExists(f)),
    readFile: (f) => virtual.get(f) ?? (f.startsWith(ROOT) ? undefined : ts.sys.readFile(f)),
    directoryExists: (d) => folders.has(d) || d === ROOT || (!d.startsWith(ROOT) && ts.sys.directoryExists(d)),
    getDirectories: () => [],
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  const resolves = (fromFile, specifier) => {
    const { resolvedModule } = ts.resolveModuleName(specifier, `${ROOT}/${fromFile}`, options, host);
    return resolvedModule !== undefined && !resolvedModule.isExternalLibraryImport && resolvedModule.resolvedFileName.startsWith(`${ROOT}/`);
  };
  return { service, resolves, fileCount: files.length, readText: (p) => texts.get(p) };
}

/** Innermost node that starts at `pos`. */
function nodeAt(sourceFile, pos) {
  let found;
  const visit = (node) => {
    if (pos < node.getStart(sourceFile) || pos >= node.getEnd()) return;
    found = node;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
  return found;
}

/** True if the reference only re-exports the name (`export { x } from`, `export { x }`, `export *`). */
function isReExportOnly(node) {
  for (let n = node; n !== undefined; n = n.parent) {
    if (ts.isExportDeclaration(n)) return true;
    if (ts.isSourceFile(n)) return false;
  }
  return false;
}

/** Position of the export's name in its declaring file, or undefined (recorded as an oracle error). */
function exportPosition(program, file, name) {
  const sourceFile = program.getSourceFile(`${ROOT}/${file}`);
  if (sourceFile === undefined) return undefined;
  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (moduleSymbol === undefined) return undefined;
  const symbol = checker.getExportsOfModule(moduleSymbol).find((s) => s.escapedName === name);
  const declaration = symbol?.declarations?.find((d) => d.getSourceFile() === sourceFile) ?? symbol?.declarations?.[0];
  if (declaration === undefined) return undefined;
  const nameNode = ts.isExportAssignment(declaration) ? declaration.expression : ts.getNameOfDeclaration(declaration);
  return { fileName: declaration.getSourceFile().fileName, pos: (nameNode ?? declaration).getStart() };
}

function oracleConsumers(oracle, origin, name) {
  const program = oracle.service.getProgram();
  const at = exportPosition(program, origin, name);
  if (at === undefined) return { error: 'export not found at base' };
  const referenced = oracle.service.findReferences(at.fileName, at.pos) ?? [];
  const files = new Set();
  const reExportOnly = new Set(); // files whose only references re-export it (diagnostic, see causes())
  for (const group of referenced) {
    for (const ref of group.references) {
      if (!ref.fileName.startsWith(`${ROOT}/`)) continue;
      const file = ref.fileName.slice(ROOT.length + 1);
      if (file === origin) continue;
      const node = nodeAt(program.getSourceFile(ref.fileName), ref.textSpan.start);
      if (node !== undefined && isReExportOnly(node)) {
        reExportOnly.add(file);
        continue;
      }
      files.add(file);
    }
  }
  for (const file of files) reExportOnly.delete(file);
  return { files, reExportOnly };
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/** DiffWatch's claim for Q1: consumers, plus tests that import the export by name (decision #6). */
function diffWatchSet(finding) {
  const entries = new Map();
  for (const c of finding.consumers) entries.set(c.file, c.path);
  for (const t of finding.tests) if (t.importsChangedName) entries.set(t.file, t.path);
  return entries;
}

/** A DiffWatch path the oracle cannot follow: some import step doesn't resolve with TypeScript alone. */
function oracleCanFollow(oracle, path) {
  return path.every((step) => step.specifier === undefined || oracle.resolves(step.file, step.specifier));
}

/**
 * Why a file is a mismatch. Diagnostic only: it explains the numbers and never changes them.
 * - re-export-in-file-with-code: DiffWatch counts `export { x } from` in a file that also has its own
 *   code as a use (src/graph/consumers.ts); the oracle doesn't count re-exports.
 * - whole-module: DiffWatch's path takes the whole module (`import * as`, `export * as`, `import()`),
 *   so it can't tell whether the file uses this name.
 * - listed-as-whole-module-test: a missed file DiffWatch does list, as a test that takes the whole module.
 */
function fpCause(truth, path, readText) {
  const last = path.at(-1);
  if (truth.reExportOnly.has(last.file)) return 're-export-in-file-with-code';
  if (path.some((step) => step.specifier !== undefined && takesWholeModule(readText(step.file), step))) return 'whole-module';
  return 'other';
}

function takesWholeModule(text, step) {
  if (text === undefined) return false;
  const escaped = step.specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const quoted = `['"\`]${escaped}['"\`]`;
  return new RegExp(`\\*\\s*as\\s+\\w+\\s+from\\s*${quoted}`).test(text) || new RegExp(`(import|require)\\s*\\(\\s*${quoted}`).test(text);
}

function fnCause(finding, file) {
  return finding.tests.some((t) => t.file === file && !t.importsChangedName) ? 'listed-as-whole-module-test' : 'not-listed';
}

function scoreFinding(oracle, finding) {
  const claimed = diffWatchSet(finding);
  const truth = oracleConsumers(oracle, finding.export.file, finding.export.name);
  if (truth.error !== undefined) return { id: finding.id, error: truth.error };
  const tp = [], fp = [], fn = [], unresolvable = [];
  for (const [file, path] of claimed) {
    if (truth.files.has(file)) tp.push(file);
    else if (!oracleCanFollow(oracle, path)) unresolvable.push(file);
    else fp.push(file);
  }
  for (const file of truth.files) if (!claimed.has(file)) fn.push(file);
  const causes = {};
  for (const file of fp) causes[file] = fpCause(truth, claimed.get(file), oracle.readText);
  for (const file of fn) causes[file] = fnCause(finding, file);
  return { id: finding.id, tp: tp.sort(), fp: fp.sort(), fn: fn.sort(), unresolvable: unresolvable.sort(), causes };
}

function totals(scored) {
  const t = { findings: 0, tp: 0, fp: 0, fn: 0, unresolvable: 0, errors: 0 };
  for (const s of scored) {
    if (s.error !== undefined) { t.errors++; continue; }
    t.findings++;
    t.tp += s.tp.length; t.fp += s.fp.length; t.fn += s.fn.length; t.unresolvable += s.unresolvable.length;
  }
  t.causes = {};
  for (const s of scored) for (const cause of Object.values(s.causes ?? {})) t.causes[cause] = (t.causes[cause] ?? 0) + 1;
  t.precision = t.tp + t.fp === 0 ? null : t.tp / (t.tp + t.fp);
  t.recall = t.tp + t.fn === 0 ? null : t.tp / (t.tp + t.fn);
  return t;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const setName = process.argv[2];
const config = JSON.parse(readFileSync(posix.join(HERE, 'consumer-sets.json'), 'utf8'));
const set = config.sets[setName];
if (set === undefined) {
  console.error(`usage: node bench/consumers.mjs <${Object.keys(config.sets).join('|')}>`);
  process.exit(2);
}
const log = (line) => console.error(line);
const results = { set: setName, rule: config.rule, typescript: ts.version, repos: [] };

for (const entry of set) {
  const repo = posix.join(HERE, entry.path);
  log(`${entry.name}: selecting commits`);
  const { tip, scanned, selected } = selectCommits(repo, config.rule.cutoff, config.rule.perRepo, config.rule.maxScan, log);
  const commits = [];
  for (const { commit, parent, report } of selected) {
    const started = Date.now();
    const oracle = buildOracle(repo, parent);
    // Added exports don't exist at base, so the base-commit oracle has nothing to compare them with.
    const scorable = report.findings.filter((f) => f.export.status !== 'added');
    const scored = scorable.map((f) => scoreFinding(oracle, f));
    commits.push({
      commit, parent,
      findings: report.findings.length,
      skippedAdded: report.findings.length - scorable.length,
      oracleFiles: oracle.fileCount,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      scored,
    });
    log(`  scored ${commit.slice(0, 7)} in ${commits.at(-1).seconds}s`);
  }
  results.repos.push({ name: entry.name, tip, scanned, commits, totals: totals(commits.flatMap((c) => c.scored)) });
}
results.totals = totals(results.repos.flatMap((r) => r.commits.flatMap((c) => c.scored)));

mkdirSync(posix.join(HERE, 'results'), { recursive: true });
writeFileSync(posix.join(HERE, 'results', `consumers-${setName}.json`), JSON.stringify(results, null, 2) + '\n');
for (const r of results.repos) console.log(r.name, JSON.stringify(r.totals));
console.log('ALL', JSON.stringify(results.totals));
