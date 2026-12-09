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
import { loadSet } from './sets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = '/repo'; // virtual folder the base files live in
// DIFFWATCH_CLI: score another build (a before/after comparison) against the same oracle.
const CLI = process.env.DIFFWATCH_CLI ?? posix.join(HERE, '..', 'dist', 'cli.js');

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

// Wall time of the last run, recorded with each selected commit (Q5 on unseen code; added for heldout3).
let lastRunSeconds = 0;
function runDiffWatch(repo, base, head) {
  const started = Date.now();
  const r = spawnSync('node', [CLI, 'analyze', '--repo', repo, '--base', base, '--head', head, '--json'], {
    maxBuffer: 2 ** 30,
    encoding: 'utf8',
  });
  lastRunSeconds = Math.round((Date.now() - started) / 100) / 10;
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
    selected.push({ commit, parent, report, analyzeSeconds: lastRunSeconds });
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

/**
 * Workspace packages at `sha`, as a package manager would link them: `/repo/node_modules/<name>` ->
 * the package's folder. Only the link is ours; which file a specifier reaches (`exports`, conditions,
 * `types`, `main`) is decided by TypeScript's own resolver. No build output is guessed: a package whose
 * entry points only name files that are built (not in git) stays unresolved (methodology change 8).
 */
function workspaceLinks(repo, sha, allPaths) {
  const manifests = allPaths.filter((p) => posix.basename(p) === 'package.json' && !p.split('/').includes('node_modules'));
  const texts = readBlobs(repo, sha, manifests);
  const links = new Map();
  const manifestTexts = new Map();
  for (const path of manifests) {
    const text = texts.get(path);
    manifestTexts.set(`${ROOT}/${path}`, text);
    try {
      const name = JSON.parse(text).name;
      if (typeof name === 'string' && !links.has(name)) links.set(name, `${ROOT}/${posix.dirname(path)}`.replace(/\/\.$/, ''));
    } catch { /* not JSON: not a package */ }
  }
  return { links, manifestTexts };
}

/**
 * Script files (no top-level import/export) with `declare module 'pkg'` for a workspace package. The
 * oracle compiles the whole repo as ONE program, where such a file replaces the real package for every
 * importer; in the repo it only lives in its own small project (a lint test fixture, say). They are left
 * out. Augmentations (`declare module` inside a module file) merge with the package and stay in.
 */
function shadowingDeclarations(virtual, links) {
  const found = [];
  for (const [file, text] of virtual) {
    if (!file.endsWith('.d.ts') || !/declare\s+module\s+['"]/.test(text)) continue;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
    if (ts.isExternalModule(sf)) continue;
    const names = sf.statements.filter((st) => ts.isModuleDeclaration(st) && ts.isStringLiteral(st.name)).map((st) => st.name.text);
    if (names.some((n) => links.has(n) || [...links.keys()].some((l) => n.startsWith(`${l}/`)))) found.push(file);
  }
  return found;
}

/**
 * Oracle tier (methodology change 8). `strict` (the default and the headline): TypeScript alone, on the
 * files in git. `preconstruct-dev`: also writes the `dist/` redirect files that `preconstruct dev`
 * writes in a checkout (each one `export * from '../src/<entrypoint>'`), from the repo's own
 * `preconstruct` config. A sensitivity check for repos whose packages only publish build output.
 */
const TIER = process.env.ORACLE_TIER ?? 'strict';
if (!['strict', 'preconstruct-dev'].includes(TIER)) throw new Error(`unknown ORACLE_TIER ${TIER}`);

/** `packages/*` and `packages/!(a|b)`, the forms preconstruct configs use. */
function globMatches(glob, dir) {
  const source = glob.replace(/[.+^${}|[\]\\]/g, (c) => (c === '|' ? '|' : `\\${c}`))
    .replace(/!\\\(([^)]*)\\\)/g, (_, alts) => `(?!(?:${alts.replace(/\\\|/g, '|')})(?:/|$))[^/]+`)
    .replace(/\*/g, '[^/]*');
  return new RegExp(`^${source}$`).test(dir);
}

/** Every string target in an `exports` value, through nested conditions. */
function exportTargets(value) {
  if (typeof value === 'string') return [value];
  if (value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap(exportTargets);
}

/** The `dist/` declaration redirects `preconstruct dev` would write: path -> text. */
function preconstructRedirects(manifestTexts) {
  const redirects = new Map();
  const rootText = manifestTexts.get(`${ROOT}/package.json`);
  let globs = [];
  try { globs = JSON.parse(rootText ?? '{}').preconstruct?.packages ?? []; } catch { /* no root config */ }
  for (const [manifest, text] of manifestTexts) {
    const dir = posix.dirname(manifest);
    let json;
    try { json = JSON.parse(text); } catch { continue; }
    const relDir = dir.slice(ROOT.length + 1);
    if (json.preconstruct === undefined && !globs.some((g) => globMatches(g, relDir))) continue;
    const entrypoints = json.preconstruct?.entrypoints ?? ['index.ts'];
    for (const entry of entrypoints) {
      const source = entry.replace(/^\.\//, '');
      const publicPath = source.replace(/(^|\/)index\.[cm]?[jt]sx?$/, '').replace(/\.[cm]?[jt]sx?$/, '');
      const key = publicPath === '' ? '.' : `./${publicPath}`;
      const targets = json.exports === undefined ? [json.main, json.module].filter(Boolean) : exportTargets(json.exports[key]);
      for (const target of targets) {
        const declaration = posix.join(dir, target).replace(/\.mjs$/, '.d.mts').replace(/\.cjs$/, '.d.cts').replace(/\.js$/, '.d.ts');
        if (!declaration.includes('.d.')) continue;
        let to = posix.relative(posix.dirname(declaration), posix.join(dir, 'src', source)).replace(/\.[cm]?[jt]sx?$/, '.js');
        if (!to.startsWith('.')) to = `./${to}`;
        redirects.set(declaration, `export * from '${to}';\n`);
      }
    }
  }
  return redirects;
}

export function buildOracle(repo, sha) {
  const allPaths = git(repo, ['ls-tree', '-r', '--name-only', '-z', sha]).split('\0').filter(Boolean);
  const files = allPaths.filter((p) => isCodeFile(p) && !p.split('/').includes('node_modules'));
  const texts = readBlobs(repo, sha, [...files, 'tsconfig.json']);
  const options = compilerOptions(texts.get('tsconfig.json'));
  const virtual = new Map(files.map((p) => [`${ROOT}/${p}`, texts.get(p) ?? '']));
  const { links, manifestTexts } = workspaceLinks(repo, sha, allPaths);
  const shadowing = shadowingDeclarations(virtual, links);
  for (const f of shadowing) virtual.delete(f);
  // Redirects are files a build step writes, so they can be resolved and read but are never scored.
  const generated = TIER === 'preconstruct-dev' ? preconstructRedirects(manifestTexts) : new Map();
  for (const [f, text] of generated) virtual.set(f, text);
  const folders = new Set();
  for (const p of [...virtual.keys(), ...manifestTexts.keys()]) {
    for (let d = posix.dirname(p); d !== '/' && !folders.has(d); d = posix.dirname(d)) folders.add(d);
  }
  // `/repo/node_modules/@scope/pkg/src/x.ts` -> `/repo/packages/pkg/src/x.ts`; anything else unchanged.
  const NM = `${ROOT}/node_modules/`;
  const unlink = (f) => {
    if (!f.startsWith(NM)) return f;
    const parts = f.slice(NM.length).split('/');
    const n = parts[0].startsWith('@') ? 2 : 1;
    const target = links.get(parts.slice(0, n).join('/'));
    return target === undefined ? f : [target, ...parts.slice(n)].join('/');
  };
  const trim = (d) => (d.length > 1 && d.endsWith('/') ? d.slice(0, -1) : d);
  const outside = (f) => !f.startsWith(`${ROOT}/`) && f !== ROOT;
  const readText = (f) => virtual.get(f) ?? manifestTexts.get(f) ?? (outside(f) ? ts.sys.readFile(f) : undefined);
  const host = {
    getScriptFileNames: () => [...virtual.keys()],
    getScriptVersion: () => '1',
    getScriptSnapshot: (f) => {
      const text = readText(unlink(f));
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => ROOT,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => { const r = unlink(f); return virtual.has(r) || manifestTexts.has(r) || (outside(r) && ts.sys.fileExists(r)); },
    readFile: (f) => readText(unlink(f)),
    // TypeScript asks with a trailing slash for directory imports (`..`, `./lib/`): methodology change 8.
    directoryExists: (d) => {
      const dir = unlink(trim(d));
      return folders.has(dir) || dir === ROOT || dir === `${ROOT}/node_modules` || (outside(dir) && ts.sys.directoryExists(dir));
    },
    // Symlinks resolve to the package's real folder, so its files are the same source files as the repo's.
    realpath: (f) => unlink(f),
    getDirectories: () => [],
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  function resolves(fromFile, specifier) {
    const { resolvedModule } = ts.resolveModuleName(specifier, `${ROOT}/${fromFile}`, options, host);
    if (resolvedModule === undefined) return false;
    const file = resolvedModule.resolvedFileName;
    // A workspace package is a repo file once its link is followed; a real dependency is not in git.
    if (!virtual.has(file) || file.includes('/node_modules/')) return false;
    // Through a redirect, the step resolves if the redirect's own target does.
    if (generated.has(file)) return resolves(file.slice(ROOT.length + 1), /from '([^']+)'/.exec(generated.get(file))[1]);
    return true;
  }
  return { service, resolves, fileCount: files.length, readText: (p) => texts.get(p), links, shadowing, generated };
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

/**
 * Positions of every declaration of the export (decision: methodology change 6). A name can be
 * declared twice, `interface X` and `const X`: findReferences filters by the MEANING at the position
 * it is given, so asking at the interface alone misses every value use. All are asked and merged.
 */
function exportPositions(program, file, name) {
  const sourceFile = program.getSourceFile(`${ROOT}/${file}`);
  if (sourceFile === undefined) return [];
  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (moduleSymbol === undefined) return [];
  const symbol = checker.getExportsOfModule(moduleSymbol).find((s) => s.escapedName === name);
  return (symbol?.declarations ?? []).map((declaration) => {
    const nameNode = ts.isExportAssignment(declaration) ? declaration.expression : ts.getNameOfDeclaration(declaration);
    return { fileName: declaration.getSourceFile().fileName, pos: (nameNode ?? declaration).getStart() };
  });
}

export function oracleConsumers(oracle, origin, name) {
  const program = oracle.service.getProgram();
  const positions = exportPositions(program, origin, name);
  if (positions.length === 0) return { error: 'export not found at base' };
  const referenced = positions.flatMap((at) => oracle.service.findReferences(at.fileName, at.pos) ?? []);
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
function diffWatchSet(finding, { confirmedTests = false } = {}) {
  const entries = new Map();
  for (const c of finding.consumers) entries.set(c.file, c.path);
  for (const t of finding.tests) if (t.importsChangedName || (confirmedTests && t.distance === 1 && t.usage === undefined)) entries.set(t.file, t.path);
  return entries;
}

/** Each claimed file's usage (decision #65): 'confirmed' unless the report says otherwise. Diagnostic only. */
function usageOfClaims(finding) {
  const usage = new Map();
  for (const c of [...finding.consumers, ...finding.tests]) usage.set(c.file, c.usage ?? 'confirmed');
  return usage;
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
  // `export * from` never names the export, so the oracle has no reference to call a re-export.
  if (isExportStar(readText(last.file), last.specifier)) return 're-export-in-file-with-code';
  if (path.some((step) => step.specifier !== undefined && takesWholeModule(readText(step.file), step))) return 'whole-module';
  return 'other';
}

function isExportStar(text, specifier) {
  if (text === undefined || specifier === undefined) return false;
  const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`export\\s*\\*\\s*from\\s*['"\`]${escaped}['"\`]`).test(text);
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
  const usage = usageOfClaims(finding);
  const notConfirmed = {};
  for (const file of [...tp, ...fp, ...unresolvable]) if (usage.get(file) !== 'confirmed') notConfirmed[file] = usage.get(file);
  // Missed files that DiffWatch does list, as a test reached without importing the name: the usage
  // DiffWatch gave each one (decision #65). Diagnostic only: Q1's definition is unchanged.
  const fnListedTestUsage = {};
  for (const file of fn) if (usage.has(file)) fnListedTestUsage[file] = usage.get(file);
  // Variant (methodology change 9): tests that take the module themselves (distance 1) and whose use
  // DiffWatch confirmed (`z.name`) count as claims too. Tests reached through other files never do.
  const variant = { tp: 0, fp: 0, fn: 0, unresolvable: 0 };
  const claimedV = diffWatchSet(finding, { confirmedTests: true });
  for (const [file, path] of claimedV) {
    if (truth.files.has(file)) variant.tp++;
    else if (!oracleCanFollow(oracle, path)) variant.unresolvable++;
    else variant.fp++;
  }
  for (const file of truth.files) if (!claimedV.has(file)) variant.fn++;
  return { id: finding.id, tp: tp.sort(), fp: fp.sort(), fn: fn.sort(), unresolvable: unresolvable.sort(), causes, notConfirmed, fnListedTestUsage, withConfirmedTests: variant };
}

function totals(scored) {
  const t = { findings: 0, tp: 0, fp: 0, fn: 0, unresolvable: 0, errors: 0 };
  for (const s of scored) {
    if (s.error !== undefined) { t.errors++; continue; }
    t.findings++;
    t.tp += s.tp.length; t.fp += s.fp.length; t.fn += s.fn.length; t.unresolvable += s.unresolvable.length;
  }
  // Confirmed-only: the same claims, minus those DiffWatch itself marks as not confirmed (decision #65).
  const c = { tp: 0, fp: 0, fn: 0, unresolvable: 0 };
  t.byUsage = {};
  for (const s of scored) {
    if (s.error !== undefined) continue;
    const nc = s.notConfirmed ?? {};
    const tpDropped = s.tp.filter((f) => f in nc).length;
    c.tp += s.tp.length - tpDropped;
    c.fp += s.fp.filter((f) => !(f in nc)).length;
    c.fn += s.fn.length + tpDropped;
    c.unresolvable += s.unresolvable.filter((f) => !(f in nc)).length;
    for (const [list, label] of [[s.tp, 'tp'], [s.fp, 'fp'], [s.unresolvable, 'unjudged']]) {
      for (const f of list) {
        const u = nc[f] ?? 'confirmed';
        t.byUsage[u] ??= { tp: 0, fp: 0, unjudged: 0 };
        t.byUsage[u][label]++;
      }
    }
  }
  t.confirmedOnly = { ...c, precision: c.tp + c.fp === 0 ? null : c.tp / (c.tp + c.fp), recall: c.tp + c.fn === 0 ? null : c.tp / (c.tp + c.fn) };
  const v = { tp: 0, fp: 0, fn: 0, unresolvable: 0 };
  for (const s of scored) if (s.withConfirmedTests) for (const k of Object.keys(v)) v[k] += s.withConfirmedTests[k];
  t.withConfirmedTests = { ...v, precision: v.tp + v.fp === 0 ? null : v.tp / (v.tp + v.fp), recall: v.tp + v.fn === 0 ? null : v.tp / (v.tp + v.fn) };
  t.fnListedTestUsage = {};
  for (const s of scored) for (const u of Object.values(s.fnListedTestUsage ?? {})) t.fnListedTestUsage[u] = (t.fnListedTestUsage[u] ?? 0) + 1;
  t.causes = {};
  for (const s of scored) for (const cause of Object.values(s.causes ?? {})) t.causes[cause] = (t.causes[cause] ?? 0) + 1;
  t.precision = t.tp + t.fp === 0 ? null : t.tp / (t.tp + t.fp);
  t.recall = t.tp + t.fn === 0 ? null : t.tp / (t.tp + t.fn);
  // Coverage and sensitivity (methodology change 8): what the headline would be if every claim the
  // oracle can't judge were wrong, or were right. The headline is on judged claims only.
  const claims = t.tp + t.fp + t.unresolvable;
  t.claims = claims;
  t.coverage = claims === 0 ? null : (t.tp + t.fp) / claims;
  t.sensitivity = claims === 0 ? null : {
    allUnjudgedWrong: { precision: t.tp / claims, recall: t.recall },
    allUnjudgedRight: { precision: (t.tp + t.unresolvable) / claims, recall: t.tp + t.unresolvable + t.fn === 0 ? null : (t.tp + t.unresolvable) / (t.tp + t.unresolvable + t.fn) },
  };
  return t;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

// Run only as a script: bench/unjudged.mjs imports the oracle from here.
if (process.argv[1] === fileURLToPath(import.meta.url)) main();

function main() {
  const setName = process.argv[2];
  const config = JSON.parse(readFileSync(posix.join(HERE, 'consumer-sets.json'), 'utf8'));
  const set = loadSet(setName);
  if (set === undefined) {
    console.error(`usage: node bench/consumers.mjs <${[...Object.keys(config.sets), 'heldout2', 'heldout3'].join('|')}>`);
    process.exit(2);
  }
  const log = (line) => console.error(line);
  const results = { set: setName, rule: config.rule, typescript: ts.version, oracleTier: TIER, cli: process.env.DIFFWATCH_CLI ?? 'dist/cli.js', repos: [] };

  for (const entry of set) {
    const repo = posix.join(HERE, entry.path);
    log(`${entry.name}: selecting commits`);
    const { tip, scanned, selected } = selectCommits(repo, config.rule.cutoff, config.rule.perRepo, config.rule.maxScan, log);
    const commits = [];
    for (const { commit, parent, report, analyzeSeconds } of selected) {
      const started = Date.now();
      const oracle = buildOracle(repo, parent);
      // Added exports don't exist at base, so the base-commit oracle has nothing to compare them with.
      const scorable = report.findings.filter((f) => f.export.status !== 'added');
      const scored = scorable.map((f) => scoreFinding(oracle, f));
      commits.push({
        commit, parent,
        findings: report.findings.length,
        analyzeSeconds,
        incomplete: report.incomplete !== undefined,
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
  writeFileSync(posix.join(HERE, 'results', `consumers-${setName}${process.env.RESULT_SUFFIX ?? ''}.json`), JSON.stringify(results, null, 2) + '\n');
  for (const r of results.repos) console.log(r.name, JSON.stringify(r.totals));
  console.log('ALL', JSON.stringify(results.totals));
}
