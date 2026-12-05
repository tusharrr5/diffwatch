// Pipeline stage 2: maps changed lines to the exported declarations they belong to.
// Takes: one FileChange plus the file parsed at base and at head. Returns: TouchedExport[].
// "Touched" means the export may have changed; stage 3 decides whether it really did.
import { Node, type SourceFile } from 'ts-morph';
import type { FileChange } from '../types.js';
import { fileDeclarations, overlaps, type Declaration, type FileDeclarations } from './declarations.js';

export type TouchedExport = {
  file: string;
  name: string;
  /** The export at base / head; missing on the side where it doesn't exist. */
  base?: Declaration;
  head?: Declaration;
  /** A changed line is inside the export itself, or the export appeared/disappeared. */
  directlyChanged: boolean;
  /** Private helpers this export uses (directly or through other helpers) that have changed lines. */
  changedHelpers: string[];
  /** The helper declarations at base/head, so stage 3 can check whether they really changed. */
  baseHelpers: Map<string, Declaration>;
  headHelpers: Map<string, Declaration>;
};

const EMPTY: FileDeclarations = { exports: new Map(), helpers: new Map() };

export function findTouchedExports(
  change: FileChange,
  baseFile: SourceFile | undefined,
  headFile: SourceFile | undefined,
): TouchedExport[] {
  const base = baseFile ? fileDeclarations(baseFile) : EMPTY;
  const head = headFile ? fileDeclarations(headFile) : EMPTY;

  // 1. Exports whose own lines changed, on either side.
  const direct = new Set<string>([
    ...namesTouchedBy(base.exports, change.baseRanges),
    ...namesTouchedBy(head.exports, change.headRanges),
  ]);
  // 2. Exports that exist on only one side (also catches `export { x }` lists far from x).
  for (const name of base.exports.keys()) if (!head.exports.has(name)) direct.add(name);
  for (const name of head.exports.keys()) if (!base.exports.has(name)) direct.add(name);

  // 3. Exports that use a private helper whose lines changed.
  const changedHelpers = new Set<string>([
    ...namesTouchedBy(base.helpers, change.baseRanges),
    ...namesTouchedBy(head.helpers, change.headRanges),
  ]);
  const helpersByExport = new Map<string, string[]>();
  for (const name of new Set([...base.exports.keys(), ...head.exports.keys()])) {
    // Prefer head: that's the code that will run after the PR.
    const side = head.exports.has(name) ? head : base;
    const used = helpersUsedBy(side.exports.get(name)!, side.helpers);
    const changed = [...used].filter((helper) => changedHelpers.has(helper)).sort();
    if (changed.length > 0) helpersByExport.set(name, changed);
  }

  const names = new Set([...direct, ...helpersByExport.keys()]);
  return [...names].sort().map((name) => {
    const touched: TouchedExport = {
      file: change.path,
      name,
      directlyChanged: direct.has(name),
      changedHelpers: helpersByExport.get(name) ?? [],
      baseHelpers: base.helpers,
      headHelpers: head.helpers,
    };
    const baseDeclaration = base.exports.get(name);
    const headDeclaration = head.exports.get(name);
    if (baseDeclaration) touched.base = baseDeclaration;
    if (headDeclaration) touched.head = headDeclaration;
    return touched;
  });
}

function namesTouchedBy(declarations: Map<string, Declaration>, ranges: FileChange['baseRanges']): string[] {
  return [...declarations.values()].filter((d) => overlaps(d.lines, ranges)).map((d) => d.name);
}

/**
 * Helpers used by `declaration`, following helpers that call other helpers.
 * Matched by identifier name inside this one file: cheap, and good enough because a
 * helper is only visible inside its own file. (A local variable that shadows a helper's
 * name would be a false match; that only adds a finding, never hides one.)
 */
function helpersUsedBy(declaration: Declaration, helpers: Map<string, Declaration>): Set<string> {
  const found = new Set<string>();
  const queue = [declaration];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const name of identifiersIn(current)) {
      const helper = helpers.get(name);
      if (helper !== undefined && !found.has(name) && name !== declaration.localName) {
        found.add(name);
        queue.push(helper);
      }
    }
  }
  return found;
}

function identifiersIn(declaration: Declaration): Set<string> {
  const names = new Set<string>();
  for (const node of declaration.nodes) {
    node.forEachDescendant((child) => {
      if (Node.isIdentifier(child)) names.add(child.getText());
    });
  }
  return names;
}
