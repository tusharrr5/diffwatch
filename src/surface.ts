// `diffwatch surface`: what each package in a repo publishes, mapped to source files.
// Takes: a repo path and one ref. Returns: per package, every published subpath and the source
// files it maps to (empty = unmapped), plus how many files are labelled public (decision #46).
import { buildGraph, compareText, type ImportGraph } from './graph/buildGraph.js';
import { assertGitRepo, resolveCommit } from './git/readAtRef.js';
import { loadPackages, type Package } from './repo/entryPoints.js';
import { loadSnapshot } from './repo/snapshot.js';
import { loadTestMatcher } from './repo/testFiles.js';

export type SurfaceReport = {
  schemaVersion: 1;
  ref: string;
  sha: string;
  /** Packages whose package.json names entry points, sorted by folder. */
  packages: PackageSurface[];
};

export type PackageSurface = {
  dir: string;
  name?: string;
  private: boolean;
  /** Where the entry points came from. */
  entriesFrom: 'package.json' | '.diffwatch.yml';
  subpaths: { subpath: string; sources: string[] }[];
  /** Subpaths with no source file found: findings in them would be wrongly labelled internal. */
  unmapped: string[];
  /** Files with at least one export an entry point re-exports: what `visibility: public` can be. */
  publicFiles: number;
};

export function analyzeSurface({ repo, ref }: { repo: string; ref: string }): SurfaceReport {
  assertGitRepo(repo);
  const sha = resolveCommit(repo, ref);
  const isTest = loadTestMatcher(repo, sha);
  const snapshot = loadSnapshot(repo, sha);
  const packages = loadPackages(repo, sha, snapshot.codeFiles, isTest);
  const graph = buildGraph(snapshot, packages);
  return {
    schemaVersion: 1,
    ref,
    sha,
    packages: packages
      .filter((pkg) => pkg.declared)
      .map((pkg) => surfaceOf(pkg, graph))
      .sort((a, b) => compareText(a.dir, b.dir)),
  };
}

function surfaceOf(pkg: Package, graph: ImportGraph): PackageSurface {
  const subpaths = [...pkg.exported].sort((a, b) => compareText(a.subpath, b.subpath));
  return {
    dir: pkg.dir,
    ...(pkg.name !== undefined ? { name: pkg.name } : {}),
    private: pkg.private,
    entriesFrom: pkg.entriesFrom,
    subpaths,
    unmapped: subpaths.filter((entry) => entry.sources.length === 0).map((entry) => entry.subpath),
    publicFiles: publicFiles(pkg.entries, graph).size,
  };
}

/** The entry files plus every file they re-export from, directly or through other re-exports. */
function publicFiles(entries: string[], graph: ImportGraph): Set<string> {
  const reExportsOf = new Map<string, string[]>();
  for (const edges of graph.importersOf.values()) {
    for (const edge of edges) {
      if (edge.kind === 're-export') reExportsOf.set(edge.importer, [...(reExportsOf.get(edge.importer) ?? []), edge.target]);
    }
  }
  const seen = new Set(entries);
  const queue = [...entries];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const target of reExportsOf.get(file) ?? []) {
      if (seen.has(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return seen;
}
