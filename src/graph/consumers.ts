// Pipeline stage 4b: finds every file that imports one changed export, through barrels and aliases.
// Takes: the ImportGraph, the export's file and name. Returns: Reach[] (file + evidence path),
// one per file, sorted by file. This is the symbol-level first hop (see docs/decisions.md #6).
import type { PathStep } from '../types.js';
import { compareText, type Edge, type ImportGraph } from './buildGraph.js';
import type { Usage, UsageResult } from './namespaceUsage.js';
import { distanceOf, isBetterPath, pathKey } from './paths.js';
import { code } from '../report/markdown.js';

export type Reach = {
  file: string;
  path: PathStep[];
  /** The edge into `file`, and the names `file` knows the export by: used to check "updated in this PR". */
  edge: Edge;
  localNames: string[];
  /**
   * True if some step took the whole module as a namespace (`import * as z`, `export * as core`)
   * instead of naming the export: the file can use it, but doesn't name it (decision #40).
   */
  viaNamespace: boolean;
  /**
   * How sure it is that the file uses the export (decision #65). 'confirmed' when it names it, or
   * reaches it through a namespace by a static access (`z.core.memoizer`); otherwise the file only
   * may use it, and `usageDetail` says where and why.
   */
  usage: Usage;
  usageDetail?: string;
};

/**
 * A place the export is visible under some name: its origin, or a file that re-exports it.
 * `members`: when the name there is a namespace that CONTAINS the export (`export * as core`),
 * the accesses that lead from it to the export (['memoizer']); empty when the name is the export.
 */
type State = { file: string; name: string; members: string[]; path: PathStep[]; viaNamespace?: boolean };

export function findDirectImporters(graph: ImportGraph, origin: string, name: string): Reach[] {
  const best = new Map<string, Reach>();
  const bestState = new Map<string, PathStep[]>();
  const queue: State[] = [{ file: origin, name, members: [], path: [{ file: origin, name, role: 'origin' }] }];

  while (queue.length > 0) {
    const state = queue.shift()!;
    for (const edge of graph.importersOf.get(state.file) ?? []) {
      const nextName = nameThroughEdge(edge, state.name);
      // A re-export cycle can lead back to the origin; a file doesn't consume its own export.
      if (nextName === undefined || edge.importer === origin) continue;
      const isBarrel = graph.barrels.has(edge.importer);
      const step: PathStep = {
        file: edge.importer,
        name: nextName === '*' ? state.name : nextName,
        role: isBarrel ? 'barrel' : 'importer',
        specifier: edge.specifier,
      };
      const path = [...state.path, step];
      const asNamespace = takesNamespace(edge, state.name);
      const viaNamespace = state.viaNamespace === true || asNamespace;
      // Taken as a namespace, the export is one member further away: `A.<name>.<members>`.
      const members = asNamespace ? [state.name, ...state.members] : state.members;

      // Importing it (or re-exporting it from a file that also has its own code) is a use.
      // An `export { x }` of an imported `x` isn't a second use: its import edge already is one.
      if (!isBarrel && edge.localReExport !== true) {
        const found = usageThrough(graph, edge, nextName, members);
        const current = best.get(edge.importer);
        if (found !== undefined && isBetterReach(path, viaNamespace, found.usage, current)) {
          best.set(edge.importer, {
            file: edge.importer, path, edge, localNames: [nextName], viaNamespace, usage: found.usage,
            ...(found.detail !== undefined ? { usageDetail: found.detail } : {}),
          });
        }
      }
      // Re-exports make the export visible under a (maybe new) name in another file: keep walking.
      // A state is revisited only when a better path to it is found, so cycles can't loop forever.
      if (edge.kind === 're-export') {
        const key = `${edge.importer}#${step.name}#${members.join('.')}`;
        if (isBetterPath(path, bestState.get(key))) {
          bestState.set(key, path);
          queue.push({ file: edge.importer, name: step.name, members, path, viaNamespace });
        }
      }
    }
  }
  return [...best.values()].sort((a, b) => compareText(a.file, b.file) || compareText(pathKey(a.path), pathKey(b.path)));
}

/**
 * The path by which the export is re-exported from one of `entries` (decision #34), or undefined
 * if no entry point exports it. Only re-export edges are followed: importing a name and using it
 * doesn't publish it. Breadth-first over sorted edges, so the shortest path wins, the same every run.
 */
export function publicPathOf(graph: ImportGraph, origin: string, name: string, entries: Set<string>): PathStep[] | undefined {
  const start: State = { file: origin, name, members: [], path: [{ file: origin, name, role: 'origin' }] };
  const seen = new Set([`${origin}#${name}`]);
  const queue = [start];
  while (queue.length > 0) {
    const state = queue.shift()!;
    if (entries.has(state.file)) return state.path;
    for (const edge of graph.importersOf.get(state.file) ?? []) {
      if (edge.kind !== 're-export') continue;
      const nextName = nameThroughEdge(edge, state.name);
      if (nextName === undefined) continue;
      const stepName = nextName === '*' ? state.name : nextName;
      const key = `${edge.importer}#${stepName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const role = graph.barrels.has(edge.importer) ? 'barrel' : 'importer';
      queue.push({ file: edge.importer, name: stepName, members: [], path: [...state.path, { file: edge.importer, name: stepName, role, specifier: edge.specifier }] });
    }
  }
  return undefined;
}

/**
 * How the file uses the export it took under `local` (decisions #65, #72):
 * - a re-export in a file with its own code: `re-exports`, exposure without a use here;
 * - it imported the export itself (`members` empty): confirmed, no need to look further;
 * - an import of something that contains it (a namespace, `import()`, `require()`): its accesses decide.
 */
function usageThrough(graph: ImportGraph, edge: Edge, local: string, members: string[]): UsageResult | undefined {
  // A re-export passes the name on; it doesn't use it here (decision #72). If the file also imports
  // and uses it, that import edge gives a better reach and wins.
  if (edge.kind === 're-export') {
    const what = members.length === 0 ? code(local) : `${code(local)}, which contains it,`;
    return { usage: 're-exports', detail: `re-exports ${what} without using it here; files that import it from here are listed in their own right` };
  }
  if (members.length === 0) return { usage: 'confirmed' };
  return graph.usageOf(edge, local, members);
}

const USAGE_RANK: Record<Usage, number> = { confirmed: 0, 're-exports': 1, potential: 2, 'whole-module': 3, unresolved: 4 };

/**
 * Which of two reaches into one file to keep. A more certain use wins first (decision #65): a file
 * that reaches the export by `A.x` uses it, however it was also reached. Then, between equally short
 * paths, the by-name reach wins over a namespace one, so a test that names the export is never
 * ranked as namespace-only (decision #63). Then the shortest path (decision #20).
 */
function isBetterReach(path: PathStep[], viaNamespace: boolean, usage: Usage, current: Reach | undefined): boolean {
  if (current === undefined) return true;
  if (USAGE_RANK[usage] !== USAGE_RANK[current.usage]) return USAGE_RANK[usage] < USAGE_RANK[current.usage];
  const equallyShort = distanceOf(path) === distanceOf(current.path) && path.length === current.path.length;
  if (equallyShort && current.viaNamespace !== viaNamespace) return !viaNamespace;
  return isBetterPath(path, current.path);
}

/** True if `edge` carries the export only as part of a whole-module binding (namespace, `import()`). */
function takesNamespace(edge: Edge, name: string): boolean {
  if (edge.exportsAll || edge.bindings.some((binding) => binding.imported === name)) return false;
  return edge.bindings.some((binding) => binding.imported === '*');
}

/**
 * The name the export has on the other side of `edge`, or undefined if the edge doesn't carry it.
 * '*' means the whole module is taken (namespace import, `import()`, `require()`).
 */
function nameThroughEdge(edge: Edge, name: string): string | undefined {
  if (edge.exportsAll) return name === 'default' ? undefined : name;
  for (const binding of edge.bindings) {
    if (binding.imported === name) return binding.local;
  }
  for (const binding of edge.bindings) {
    if (binding.imported === '*') return binding.local;
  }
  return undefined;
}
