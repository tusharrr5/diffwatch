// Pipeline stage 4b: finds every file that imports one changed export, through barrels and aliases.
// Takes: the ImportGraph, the export's file and name. Returns: Reach[] (file + evidence path),
// one per file, sorted by file. This is the symbol-level first hop (see docs/decisions.md #6).
import type { PathStep } from '../types.js';
import { compareText, type Edge, type ImportGraph } from './buildGraph.js';
import { distanceOf, isBetterPath, pathKey } from './paths.js';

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
};

/** A place the export is visible under some name: its origin, or a file that re-exports it. */
type State = { file: string; name: string; path: PathStep[]; viaNamespace?: boolean };

export function findDirectImporters(graph: ImportGraph, origin: string, name: string): Reach[] {
  const best = new Map<string, Reach>();
  const bestState = new Map<string, PathStep[]>();
  const queue: State[] = [{ file: origin, name, path: [{ file: origin, name, role: 'origin' }] }];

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
      const viaNamespace = state.viaNamespace === true || takesNamespace(edge, state.name);

      // Importing it (or re-exporting it from a file that also has its own code) is a use.
      // An `export { x }` of an imported `x` isn't a second use: its import edge already is one.
      if (!isBarrel && edge.localReExport !== true) {
        const current = best.get(edge.importer);
        if (isBetterReach(path, viaNamespace, current)) best.set(edge.importer, { file: edge.importer, path, edge, localNames: [nextName], viaNamespace });
      }
      // Re-exports make the export visible under a (maybe new) name in another file: keep walking.
      // A state is revisited only when a better path to it is found, so cycles can't loop forever.
      if (edge.kind === 're-export') {
        const key = `${edge.importer}#${step.name}`;
        if (isBetterPath(path, bestState.get(key))) {
          bestState.set(key, path);
          queue.push({ file: edge.importer, name: step.name, path, viaNamespace });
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
  const start: State = { file: origin, name, path: [{ file: origin, name, role: 'origin' }] };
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
      queue.push({ file: edge.importer, name: stepName, path: [...state.path, { file: edge.importer, name: stepName, role, specifier: edge.specifier }] });
    }
  }
  return undefined;
}

/** True if `edge` carries the export only as part of a whole-module namespace binding. */
/**
 * One file can reach the export by two equally short paths: `import ky from './index'` and a later
 * `import('./index')`. Then the by-name reach wins, whatever the edge order or the alphabetical
 * tie-break says, so a test that names the export is never ranked as namespace-only (decision #63).
 */
function isBetterReach(path: PathStep[], viaNamespace: boolean, current: Reach | undefined): boolean {
  if (current === undefined) return true;
  const equallyShort = distanceOf(path) === distanceOf(current.path) && path.length === current.path.length;
  if (equallyShort && current.viaNamespace !== viaNamespace) return !viaNamespace;
  return isBetterPath(path, current.path);
}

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
