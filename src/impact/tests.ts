// Pipeline stage 5: finds the test files that reach a changed export, nearest first.
// Takes: the ImportGraph and the direct importers from stage 4. Returns: one Reach per test file,
// with its distance. Beyond the first hop the walk is file-level (docs/decisions.md #6).
import { compareText, type Edge, type ImportGraph } from '../graph/buildGraph.js';
import type { Reach } from '../graph/consumers.js';
import { distanceOf, isBetterPath } from '../graph/paths.js';
import type { IsTest } from '../repo/testFiles.js';

export type TestReach = Reach & { distance: number };

export function findTests(graph: ImportGraph, directImporters: Reach[], isTest: IsTest): TestReach[] {
  const best = new Map<string, Reach>();
  const queue: Reach[] = [];
  const offer = (reach: Reach) => {
    if (!isBetterPath(reach.path, best.get(reach.file)?.path)) return;
    best.set(reach.file, reach);
    queue.push(reach);
  };
  directImporters.forEach(offer);

  while (queue.length > 0) {
    const reach = queue.shift()!;
    if (best.get(reach.file) !== reach) continue; // a better path to this file was found meanwhile
    // A file that only re-exports the export has no code that uses it, so importing its OTHER names
    // can't reach it; importers of the re-exported name are already direct reaches (decision #72).
    if (reach.usage === 're-exports') continue;
    for (const edge of graph.importersOf.get(reach.file) ?? []) {
      if (reach.path.some((step) => step.file === edge.importer)) continue; // don't walk in a cycle
      offer({
        file: edge.importer,
        path: [
          ...reach.path,
          {
            file: edge.importer,
            name: namesTaken(edge),
            role: graph.barrels.has(edge.importer) ? 'barrel' : 'importer',
            specifier: edge.specifier,
          },
        ],
        edge,
        localNames: edge.kind === 'import' ? edge.bindings.map((b) => b.local) : [],
        viaNamespace: reach.viaNamespace,
        // Beyond the first hop the walk is file-level: the first consumer's use carries on, and its
        // detail names that consumer, since its line numbers are in that file, not in the test.
        usage: reach.usage,
        ...(reach.usageDetail !== undefined ? { usageDetail: throughDetail(reach) } : {}),
      });
    }
  }

  return [...best.values()]
    .filter((reach) => isTest(reach.file))
    .map((reach) => ({ ...reach, distance: distanceOf(reach.path) }))
    .sort((a, b) => a.distance - b.distance || compareText(a.file, b.file));
}

/**
 * True if the test reaches the changed export by its name: stage 4's walk follows the NAME, so a
 * test among the direct importers imports it. Through a namespace it counts only when the test's use
 * of the name is confirmed (`geo.circleArea(1)`), not when the namespace merely could reach it
 * (decisions #40, #69).
 */
export function importsChangedName(direct: Reach[], testFile: string): boolean {
  // A direct reach is confirmed when the test took the name itself, or used it through a namespace;
  // a re-export or an unconfirmed namespace use doesn't name it.
  return direct.some((reach) => reach.file === testFile && reach.usage === 'confirmed');
}

function throughDetail(reach: Reach): string {
  const detail = reach.usageDetail ?? '';
  return detail.startsWith('through ') ? detail : `through \`${reach.file}\`: ${detail}`;
}

/** What a file takes from the previous one, for the evidence path: "cartTotal", "a, b", "*", or "" (side effect). */
function namesTaken(edge: Edge): string {
  if (edge.exportsAll) return '*';
  const names = [...new Set(edge.bindings.map((binding) => binding.imported))].sort();
  return names.join(', ');
}
