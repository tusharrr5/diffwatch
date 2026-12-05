// Runs the whole pipeline: diff -> symbols -> contracts -> consumers -> tests -> report.
// Takes: repo path and two refs. Returns: a sorted, deterministic Report.
// This is the only file that knows about every stage; each stage only knows its own input and output.
import { compareContracts, type ContractResult } from './contracts/compare.js';
import { globalImpactReason } from './git/categorize.js';
import { diffCommits } from './git/diff.js';
import { assertGitRepo, resolveCommit } from './git/readAtRef.js';
import { buildGraph, type ImportGraph } from './graph/buildGraph.js';
import { findDirectImporters, type Reach } from './graph/consumers.js';
import { consumerStatus } from './impact/status.js';
import { findTests } from './impact/tests.js';
import { getSourceFile, loadSnapshot, type Snapshot } from './repo/snapshot.js';
import { loadTestMatcher, type IsTest } from './repo/testFiles.js';
import { sortReport, worstSeverity } from './report/sort.js';
import { findTouchedExports } from './symbols/changedExports.js';
import type { Consumer, FileChange, Finding, Report } from './types.js';

export type AnalyzeOptions = { repo: string; base: string; head: string };

const NON_JS_REASON = 'non-JS file changed: what uses it cannot be traced';

export function analyze({ repo, base, head }: AnalyzeOptions): Report {
  assertGitRepo(repo);
  const baseSha = resolveCommit(repo, base);
  const headSha = resolveCommit(repo, head);

  // Test files are decided once, from BASE, like the graph: path rules + the runner's config.
  const isTest = loadTestMatcher(repo, baseSha);

  // Stage 1
  const changes = diffCommits(repo, baseSha, headSha, isTest);
  const baseSnapshot = loadSnapshot(repo, baseSha);
  const headSnapshot = loadSnapshot(repo, headSha);
  // Stage 4 needs this; it's built once from BASE: that's where the code depending on the old contract lives.
  const graph = buildGraph(baseSnapshot);

  // A consumer is looked up by its base path; a renamed file is keyed by its old path too.
  const changeAtBase = new Map<string, FileChange>();
  for (const change of changes) changeAtBase.set(change.oldPath ?? change.path, change);

  const findings: Finding[] = [];
  for (const change of changes) {
    if (change.category !== 'source') continue;
    const basePath = change.oldPath ?? change.path;
    // Stages 2 and 3
    const touched = findTouchedExports(change, getSourceFile(baseSnapshot, basePath), getSourceFile(headSnapshot, change.path));
    for (const result of compareContracts(touched)) {
      // Stages 4 and 5
      findings.push(buildFinding(result, basePath, { graph, baseSnapshot, changeAtBase, isTest }));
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
    untraced: untracedEntries(changes, graph),
    summary: {
      breaking: findings.filter((f) => f.severity === 'breaking').length,
      possiblyBreaking: findings.filter((f) => f.severity === 'possibly-breaking').length,
      nonBreaking: findings.filter((f) => f.severity === 'non-breaking').length,
      filesChanged: changes.length,
    },
  };
  // Stage 6 (formatting) happens in report/text.ts and report/json.ts.
  return sortReport(report);
}

/** What every finding is looked up in; built once per analysis. */
type Context = { graph: ImportGraph; baseSnapshot: Snapshot; changeAtBase: Map<string, FileChange>; isTest: IsTest };

function buildFinding(result: ContractResult, origin: string, { graph, baseSnapshot, changeAtBase, isTest }: Context): Finding {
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
    // A test that imports the export is a test, never a consumer.
    consumers: direct.filter((reach) => !isTest(reach.file)).map(toConsumer),
    tests: findTests(graph, direct, isTest).map((test) => ({ ...toConsumer(test), distance: test.distance })),
  };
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
      if (changedCode.length > 0) entries.push({ ...where, reason: `dynamic import \`${dynamic.expression}\` could load any file` });
      continue;
    }
    for (const path of changedCode) {
      if (path.startsWith(dynamic.prefix)) {
        entries.push({ ...where, reason: `dynamic import \`${dynamic.expression}\` may load changed file ${path}` });
      }
    }
  }
  return entries;
}
