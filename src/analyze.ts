// Runs the whole pipeline: diff -> symbols -> contracts -> consumers -> tests -> report.
// Takes: repo path and two refs. Returns: a sorted, deterministic Report.
// This is the only file that knows about every stage; each stage only knows its own input and output.
import { addedExports, compareContracts, type ContractResult, type VarianceContext } from './contracts/compare.js';
import { computePolarity, polarityOf, type PolarityMap } from './contracts/polarity.js';
import { globalImpactReason } from './git/categorize.js';
import { code } from './report/markdown.js';
import { diffCommits } from './git/diff.js';
import { assertGitRepo, resolveCommit } from './git/readAtRef.js';
import { buildGraph, type ImportGraph } from './graph/buildGraph.js';
import { findDirectImporters, publicPathOf, type Reach } from './graph/consumers.js';
import { consumerStatus } from './impact/status.js';
import { isColocated, nameMatch } from './impact/nameMatch.js';
import { allCallersUpdated } from './impact/callersUpdated.js';
import { findTests } from './impact/tests.js';
import { loadPackages, packageOf, type Package } from './repo/entryPoints.js';
import { addBaseCopy, getSourceFile, loadSnapshot, type Snapshot } from './repo/snapshot.js';
import { loadTestMatcher, type IsTest } from './repo/testFiles.js';
import { sortReport, worstSeverity } from './report/sort.js';
import { findAugmentations, isScript, withoutAugmentations } from './symbols/augmentations.js';
import { findTouchedExports } from './symbols/changedExports.js';
import { fileDeclarations, overlaps } from './symbols/declarations.js';
import type { Consumer, FileChange, Finding, Report } from './types.js';

export type AnalyzeOptions = {
  repo: string;
  base: string;
  head: string;
  /** Also report exports that only name a changed type in their own types (decision #35). Default: off. */
  showMentions?: boolean;
  /** Also report same-signature findings that add no affected file or test (decision #41). Default: off. */
  showCovered?: boolean;
};

const NON_JS_REASON = 'non-JS file changed: what uses it cannot be traced';

export function analyze(options: AnalyzeOptions): Report {
  const { repo, base, head } = options;
  assertGitRepo(repo);
  const baseSha = resolveCommit(repo, base);
  const headSha = resolveCommit(repo, head);

  // Test files are decided once, from BASE, like the graph: path rules + the runner's config.
  const isTest = loadTestMatcher(repo, baseSha);

  // Stage 1
  const changes = diffCommits(repo, baseSha, headSha, isTest);
  const baseSnapshot = loadSnapshot(repo, baseSha);
  const headSnapshot = loadSnapshot(repo, headSha);
  // What each package publishes, from BASE: that's the API users depended on. The graph needs it
  // too, for imports by package name ('zod/v4').
  const packages = loadPackages(repo, baseSha, baseSnapshot.codeFiles, isTest);
  // Stage 4 needs this; it's built once from BASE: that's where the code depending on the old contract lives.
  const graph = buildGraph(baseSnapshot, packages);

  // A consumer is looked up by its base path; a renamed file is keyed by its old path too.
  const changeAtBase = new Map<string, FileChange>();
  for (const change of changes) changeAtBase.set(change.oldPath ?? change.path, change);

  // For stage 3's variance check: which way data flows through each type (from base, like the
  // graph), and a copy of every changed file's base text inside the head program. All copies
  // are added before any type is asked for, so the head program is rebuilt only once.
  const polarity = computePolarity(baseSnapshot, isTest);
  const sourceChanges = changes.filter((change) => change.category === 'source');
  const variances = new Map(sourceChanges.map((change) => [change.path, varianceFor(change, baseSnapshot, headSnapshot, polarity)]));

  const findings: Finding[] = [];
  const hiddenMentionOnly: string[] = [];
  const hiddenCovered: string[] = [];
  const added: string[] = [];
  for (const change of sourceChanges) {
    const basePath = change.oldPath ?? change.path;
    // Stages 2 and 3
    const touched = findTouchedExports(change, getSourceFile(baseSnapshot, basePath), getSourceFile(headSnapshot, change.path));
    added.push(...addedExports(touched).map((name) => `${change.path}#${name}`));
    const results = compareContracts(touched, variances.get(change.path));
    const visibility = visibilityInFile(results, (name) => visibilityOf(graph, packages, basePath, name));
    const built: { result: ContractResult; finding: Finding }[] = [];
    for (const result of results) {
      const shown = visibility.get(result.export.name)!;
      // Its consumers are already covered by the finding for the type it names: hide it by default,
      // unless it is the public face of a risky change (decision #37).
      const publicRisk = shown.visibility === 'public' && namesRiskyType(result, results);
      if (result.mentionOnly && !publicRisk && !options.showMentions) {
        hiddenMentionOnly.push(`${result.export.file}#${result.export.name}`);
        continue;
      }
      // Stages 4 and 5
      built.push({ result, finding: buildFinding(result, basePath, shown, { graph, baseSnapshot, changeAtBase, isTest, packages }) });
    }
    for (const { finding } of built) if (allCallersUpdated(finding)) finding.callersUpdated = true;
    for (const { result, finding } of built) {
      if (!options.showCovered && isCovered(result, finding, built)) hiddenCovered.push(finding.id);
      else findings.push(finding);
    }
  }

  const report: Report = {
    schemaVersion: 1,
    base: { ref: base, sha: baseSha },
    head: { ref: head, sha: headSha },
    findings,
    globalImpact: changes
      .filter((change) => change.category === 'global')
      .map((change) => ({ file: change.path, reason: globalImpactReason(change.path)! })),
    untraced: [...untracedEntries(changes, graph), ...sourceChanges.flatMap((change) => augmentationEntries(change, baseSnapshot, headSnapshot))],
    ...(hiddenMentionOnly.length > 0 ? { hiddenMentionOnly } : {}),
    ...(hiddenCovered.length > 0 ? { hiddenCovered } : {}),
    ...(added.length > 0 ? { addedExports: added } : {}),
    summary: {
      // An internal break whose every caller was updated here can't break anything (decision #52).
      breaking: findings.filter((f) => f.severity === 'breaking' && !f.callersUpdated).length,
      possiblyBreaking: findings.filter((f) => f.severity === 'possibly-breaking').length,
      nonBreaking: findings.filter((f) => f.severity === 'non-breaking').length,
      filesChanged: changes.length,
      ...(callersUpdatedCount(findings) > 0 ? { breakingCallersUpdated: callersUpdatedCount(findings) } : {}),
    },
  };
  // Stage 6 (formatting) happens in report/text.ts and report/json.ts.
  return sortReport(report);
}

function callersUpdatedCount(findings: Finding[]): number {
  return findings.filter((f) => f.callersUpdated).length;
}

/** Adds the base copy of one changed file to the head program and returns its VarianceContext. */
function varianceFor(change: FileChange, base: Snapshot, head: Snapshot, polarity: PolarityMap): VarianceContext {
  const baseFile = getSourceFile(base, change.oldPath ?? change.path);
  const copy = baseFile && getSourceFile(head, change.path) ? baseCopyOf(head, change.path, baseFile.getFullText()) : undefined;
  let copyExports: ReturnType<typeof fileDeclarations>['exports'] | undefined;
  return {
    polarityOf: (declaration) => polarityOf(polarity, declaration),
    // Read lazily: by then every copy is in the program, so it is built only once.
    baseCopy: (name) => {
      if (copy === undefined) return undefined;
      copyExports ??= fileDeclarations(copy).exports;
      return copyExports.get(name);
    },
  };
}

/**
 * The base copy keeps only what the file declares for itself (decision #32): augmentation blocks
 * are blanked, or they would merge old members into head types. A script has no exports to
 * compare and would redeclare its globals, so it gets no copy (variance keeps the defaults).
 */
function baseCopyOf(head: Snapshot, path: string, baseText: string) {
  if (isScript(path, baseText)) return undefined;
  return addBaseCopy(head, path, withoutAugmentations(path, baseText));
}

/** Changed lines inside `declare global` / `declare module '...'`: what relies on them is a blind spot (decision #32). */
function augmentationEntries(change: FileChange, base: Snapshot, head: Snapshot): Report['untraced'] {
  const touched = (file: ReturnType<typeof getSourceFile>, ranges: FileChange['baseRanges']) =>
    file ? findAugmentations(change.path, file.getFullText()).filter((block) => overlaps(block.lines, ranges)) : [];
  // Head first: a block that still exists is reported at its head line; a removed one at its base line.
  const blocks = [
    ...touched(getSourceFile(head, change.path), change.headRanges),
    ...touched(getSourceFile(base, change.oldPath ?? change.path), change.baseRanges),
  ];
  const seen = new Set<string>();
  return blocks
    .filter((block) => !seen.has(block.label) && seen.add(block.label))
    .map((block) => ({
      file: change.path,
      line: block.lines.start,
      reason: `changes ${code(block.label)}: it adds to types declared elsewhere, so code relying on it is not traced`,
    }));
}

/** Public if the package's entry points re-export it (decision #34). */
function visibilityOf(graph: ImportGraph, packages: Package[], origin: string, name: string): Visibility {
  const pkg = packageOf(packages, origin);
  if (pkg === undefined || !pkg.declared) return { visibility: 'internal' };
  if (pkg.entries.length === 0) return { visibility: 'unknown' };
  const path = publicPathOf(graph, origin, name, new Set(pkg.entries));
  return path === undefined ? { visibility: 'internal' } : { visibility: 'public', publicVia: path };
}

type Visibility = Pick<Finding, 'visibility' | 'publicVia' | 'publicThrough'>;

/**
 * Visibility of every result in one file. An export the entry points don't reach is still
 * public if a public export in the same file names it in its types, directly or through other
 * exports: users write `method: 'get'` into `Options` without ever importing `HttpMethod`.
 * Breadth-first from the public exports (by name), so each gets the shortest chain (decision #37).
 */
function visibilityInFile(results: ContractResult[], byEntryPoint: (name: string) => Visibility): Map<string, Visibility> {
  const byName = new Map(results.map((result) => [result.export.name, result]));
  const visibility = new Map(results.map((result) => [result.export.name, byEntryPoint(result.export.name)]));
  const queue: { name: string; chain: string[]; publicVia: Finding['publicVia'] }[] = [...visibility]
    .filter(([, v]) => v.visibility === 'public')
    .map(([name, v]) => ({ name, chain: [name], publicVia: v.publicVia }))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const used of byName.get(next.name)?.typeVia ?? []) {
      if (visibility.get(used)?.visibility !== 'internal') continue; // unknown here, already public, or not a result
      visibility.set(used, { visibility: 'public', publicVia: next.publicVia, publicThrough: next.chain });
      queue.push({ name: used, chain: [...next.chain, used], publicVia: next.publicVia });
    }
  }
  return visibility;
}

/** True if a type it names (directly or through other changed exports) is breaking or possibly-breaking. */
function namesRiskyType(result: ContractResult, results: ContractResult[]): boolean {
  const byName = new Map(results.map((r) => [r.export.name, r]));
  const seen = new Set<string>();
  const stack = [...(result.typeVia ?? [])];
  for (let name = stack.pop(); name !== undefined; name = stack.pop()) {
    if (seen.has(name)) continue;
    seen.add(name);
    const used = byName.get(name);
    if (used === undefined) continue;
    if (worstSeverity(used.changes.map((c) => c.severity)) !== 'non-breaking') return true;
    stack.push(...(used.typeVia ?? []));
  }
  return false;
}

/**
 * A cascade that tells the reader nothing new: its only change is `uses-changed-export`, and
 * every file and test it reaches is already listed by an export it uses that changed for real
 * (not itself a cascade). Like the 70 `$Zod*` schemas that all call `$ZodType` (decision #41).
 */
function isCovered(result: ContractResult, finding: Finding, built: { result: ContractResult; finding: Finding }[]): boolean {
  if (!result.changes.every((change) => change.rule === 'uses-changed-export')) return false;
  const via = new Set(result.export.indirectVia ?? []);
  const listed = new Set<string>();
  for (const other of built) {
    const isCascade = other.result.changes.every((change) => change.rule === 'uses-changed-export');
    if (!via.has(other.result.export.name) || isCascade) continue;
    for (const file of reachedFiles(other.finding)) listed.add(file);
  }
  return listed.size > 0 && reachedFiles(finding).every((file) => listed.has(file));
}

function reachedFiles(finding: Finding): string[] {
  return [...finding.consumers.map((consumer) => consumer.file), ...finding.tests.map((test) => test.file)];
}

/** What every finding is looked up in; built once per analysis. */
type Context = { graph: ImportGraph; baseSnapshot: Snapshot; changeAtBase: Map<string, FileChange>; isTest: IsTest; packages: Package[] };

function buildFinding(result: ContractResult, origin: string, visibility: Visibility, { graph, baseSnapshot, changeAtBase, isTest }: Context): Finding {
  const direct = findDirectImporters(graph, origin, result.export.name);
  const toConsumer = (reach: Reach): Consumer => ({
    file: reach.file,
    path: reach.path,
    status: consumerStatus(reach, changeAtBase.get(reach.file), getSourceFile(baseSnapshot, reach.file)),
  });
  return {
    id: `${result.export.file}#${result.export.name}`,
    export: result.export,
    severity: worstSeverity(result.changes.map((c) => c.severity)),
    changes: result.changes,
    ...visibility,
    // A test that imports the export is a test, never a consumer.
    consumers: direct.filter((reach) => !isTest(reach.file)).map(toConsumer),
    tests: findTests(graph, direct, isTest).map((test) => ({
      ...toConsumer(test),
      // Stage 4's walk follows the export's NAME, so a test in it imports the changed export itself,
      // unless it only took a whole namespace on the way (decision #40).
      importsChangedName: direct.some((reach) => reach.file === test.file && !reach.viaNamespace),
      ...(isColocated(test.file, result.export.file) ? { colocated: true as const } : {}),
      ...nameMatchOf(test.file, result),
      distance: test.distance,
    })),
  };
}

function nameMatchOf(testFile: string, result: ContractResult): { nameMatch?: string } {
  const word = nameMatch(testFile, result.export.name, result.export.file);
  return word === undefined ? {} : { nameMatch: word };
}

/** Blind spots: changed non-JS files, and dynamic imports that could load a changed file (decision #11). */
function untracedEntries(changes: FileChange[], graph: ImportGraph): Report['untraced'] {
  const entries: Report['untraced'] = changes
    .filter((change) => change.category === 'untraced')
    .map((change) => ({ file: change.path, reason: NON_JS_REASON }));

  const changedCode = changes
    .filter((change) => change.category === 'source' || change.category === 'test')
    .flatMap((change) => (change.oldPath ? [change.oldPath, change.path] : [change.path]));

  for (const dynamic of graph.dynamicImports) {
    const where = { file: dynamic.file, line: dynamic.line };
    if (dynamic.prefix === undefined) {
      if (changedCode.length > 0) entries.push({ ...where, reason: `dynamic import ${code(dynamic.expression)} could load any file` });
      continue;
    }
    for (const path of changedCode) {
      if (path.startsWith(dynamic.prefix)) {
        entries.push({ ...where, reason: `dynamic import ${code(dynamic.expression)} may load changed file ${code(path)}` });
      }
    }
  }
  return entries;
}
