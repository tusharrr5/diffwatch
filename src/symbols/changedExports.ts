// Pipeline stage 2: maps changed lines to the exported declarations they belong to.
// Takes: one FileChange plus the file parsed at base and at head. Returns: TouchedExport[].
// "Touched" means the export may have changed; stage 3 decides whether it really did.
// Also returns same-file exports that USE a touched one, so stage 3 can mark them indirect.
import { Node, SyntaxKind, type SourceFile } from 'ts-morph';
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
  /**
   * Not touched itself, but it uses (maybe through helpers or other exports) a touched export
   * of this file. Stage 3 reports it only if one of those really changed (decision #28).
   */
  indirectCandidate: boolean;
  /** Same-file exports this one references, directly or through private helpers. Sorted. */
  usesExports: string[];
  /**
   * The subset of usesExports used as a VALUE somewhere (called, read, `class extends`), not only
   * named in a type. An export that only names a changed type is "mention-only" (decision #35).
   */
  valueUses: string[];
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

  // 4. Exports that use a touched export of this file, directly or through other exports.
  const usesByExport = new Map<string, string[]>();
  const valueUsesByExport = new Map<string, string[]>();
  for (const name of new Set([...base.exports.keys(), ...head.exports.keys()])) {
    const side = head.exports.has(name) ? head : base;
    const uses = exportsUsedBy(side.exports.get(name)!, side);
    usesByExport.set(name, uses.all);
    valueUsesByExport.set(name, uses.asValue);
  }
  const touchedNames = new Set([...direct, ...helpersByExport.keys()]);
  const candidates = usersOf(touchedNames, usesByExport, (name) => base.exports.has(name) && head.exports.has(name));

  const names = new Set([...touchedNames, ...candidates]);
  return [...names].sort().map((name) => {
    const touched: TouchedExport = {
      file: change.path,
      name,
      directlyChanged: direct.has(name),
      changedHelpers: helpersByExport.get(name) ?? [],
      indirectCandidate: !touchedNames.has(name),
      usesExports: usesByExport.get(name) ?? [],
      valueUses: valueUsesByExport.get(name) ?? [],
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

/**
 * Other exports of this file that `declaration` references, itself or through the private
 * helpers it uses (`finalPrice` -> helper `withTax` -> export `roundPrice`). Name-based, like
 * helpersUsedBy: a false match adds a finding, never hides one.
 */
function exportsUsedBy(declaration: Declaration, side: FileDeclarations): { all: string[]; asValue: string[] } {
  const exportByLocalName = new Map([...side.exports.values()].map((d) => [d.localName, d.name]));
  const all = new Set<string>();
  const asValue = new Set<string>();
  // A helper reached from here runs as part of this export, so its uses count the same way.
  const declarations = [declaration, ...[...helpersUsedBy(declaration, side.helpers)].map((h) => side.helpers.get(h)!)];
  for (const current of declarations) {
    for (const [identifier, isValue] of identifierUses(current)) {
      const name = exportByLocalName.get(identifier);
      if (name === undefined || name === declaration.name) continue;
      all.add(name);
      if (isValue) asValue.add(name);
    }
  }
  return { all: [...all].sort(), asValue: [...asValue].sort() };
}

/** Each identifier in the declaration, and whether it appears at least once outside a type. */
function identifierUses(declaration: Declaration): Map<string, boolean> {
  const uses = new Map<string, boolean>();
  for (const node of declaration.nodes) {
    node.forEachDescendant((child) => {
      if (!Node.isIdentifier(child)) return;
      const name = child.getText();
      uses.set(name, (uses.get(name) ?? false) || !isInTypePosition(child, node));
    });
  }
  return uses;
}

/**
 * True if `identifier` sits inside type syntax (an annotation, an alias body, `interface X extends Y`).
 * `class X extends Y` is the exception: Y is a value there, and the class runs its code.
 */
function isInTypePosition(identifier: Node, root: Node): boolean {
  for (let current = identifier.getParent(); current !== undefined && current !== root; current = current.getParent()) {
    if (Node.isExpressionWithTypeArguments(current)) {
      const clause = current.getParent();
      const isClassExtends = Node.isHeritageClause(clause) && (Node.isClassDeclaration(clause.getParent()) || Node.isClassExpression(clause.getParent())) && clause.getToken() === SyntaxKind.ExtendsKeyword;
      return !isClassExtends;
    }
    if (Node.isTypeNode(current)) return true;
  }
  return false;
}

/** Every export that reaches one of `start` through `uses`, transitively. `start` itself is excluded. */
function usersOf(start: Set<string>, uses: Map<string, string[]>, eligible: (name: string) => boolean): Set<string> {
  const reached = new Set(start);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, used] of uses) {
      if (reached.has(name) || !eligible(name)) continue;
      if (used.some((u) => reached.has(u))) {
        reached.add(name);
        grew = true;
      }
    }
  }
  return new Set([...reached].filter((name) => !start.has(name)));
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
