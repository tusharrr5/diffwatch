// Pipeline stage 4a: builds ONE import/export graph of the whole repo in a single pass.
// Takes: a Snapshot. Returns: ImportGraph (who imports each file, which files are barrels,
// and dynamic imports we cannot follow). Walking the graph is done in consumers.ts and tests.ts.
import { posix } from 'node:path';
import { Node, SyntaxKind, type CallExpression, type ImportDeclaration, type SourceFile } from 'ts-morph';
import type { Package } from '../repo/entryPoints.js';
import { getSourceFile, type Snapshot } from '../repo/snapshot.js';
import type { LineRange } from '../types.js';
import { chainsOfCall, chainsOfImport, classifyUsage, type AccessChain, type UsageResult } from './namespaceUsage.js';
import { createResolver, type Resolver } from './resolve.js';

/** `imported` is the name in the target file ('default', or '*' for the whole module). */
export type Binding = { imported: string; local: string };

export type Edge = {
  importer: string;
  target: string;
  /** The import string as written, e.g. '@lib/math'. */
  specifier: string;
  kind: 'import' | 're-export';
  /** import: imported -> local name. re-export: imported -> exported name. */
  bindings: Binding[];
  /** `export * from '...'`: re-exports every name except 'default'. */
  exportsAll: boolean;
  /** Lines of the import statement; used to tell whether a PR updated this import. */
  lines: LineRange;
  /**
   * Only on a re-export made from an `export { x }` of an imported `x` (decision #44). It carries
   * the name on like `export { x } from`, but the file's own use of `x` is its import edge.
   */
  localReExport?: true;
  /** Only on an `import()` / `require()` edge: where the call starts, to find how its result is used. */
  call?: number;
  /** Only on an `import('./a').X.Y` type edge: the members after the first (['Y']), see decision #65. */
  typeQualifier?: string[];
};

export type DynamicImport = {
  file: string;
  line: number;
  /** The path argument as written, without outer quotes, e.g. `./plugins/${name}`. */
  expression: string;
  /** Repo-relative folder prefix the path must start with, if one can be known statically. */
  prefix?: string;
};

export type ImportGraph = {
  /** target file -> every edge pointing at it, sorted by importer then line. */
  importersOf: Map<string, Edge[]>;
  /** Files whose statements are all `export ... from` re-exports. */
  barrels: Set<string>;
  dynamicImports: DynamicImport[];
  /**
   * How the file of `edge` uses what it took under `local`, for an export reached as `members`
   * from it (`A.core.memoizer` -> ['core', 'memoizer']). Undefined: no use reaches the export.
   * Only called when the file took more than the export itself (decision #65).
   */
  usageOf: (edge: Edge, local: string, members: string[]) => UsageResult | undefined;
};

/** `packages`: the repo's package.json files, so imports by package name resolve (decision #39). */
export function buildGraph(snapshot: Snapshot, packages: Package[] = []): ImportGraph {
  const resolve = createResolver(snapshot, packages);
  const importersOf = new Map<string, Edge[]>();
  const barrels = new Set<string>();
  const dynamicImports: DynamicImport[] = [];

  for (const path of snapshot.codeFiles) {
    const file = getSourceFile(snapshot, path)!;
    if (isBarrel(file)) barrels.add(path);
    for (const edge of staticEdges(file, path, resolve)) {
      const list = importersOf.get(edge.target) ?? [];
      list.push(edge);
      importersOf.set(edge.target, list);
    }
    const { edges, unresolvable } = callEdges(file, path, resolve);
    for (const edge of [...edges, ...typeImportEdges(file, path, resolve)]) {
      importersOf.set(edge.target, [...(importersOf.get(edge.target) ?? []), edge]);
    }
    dynamicImports.push(...unresolvable);
  }

  for (const list of importersOf.values()) {
    list.sort((a, b) => compareText(a.importer, b.importer) || a.lines.start - b.lines.start);
  }
  return { importersOf, barrels, dynamicImports, usageOf: usageAnalyzer(snapshot) };
}

/** Chains depend only on the file and the binding, so they are computed once and kept. */
function usageAnalyzer(snapshot: Snapshot): ImportGraph['usageOf'] {
  const cache = new Map<string, AccessChain[]>();
  return (edge, local, members) => {
    const key = `${edge.importer}\0${edge.call ?? ''}\0${edge.lines.start}\0${local}`;
    let chains = cache.get(key);
    if (chains === undefined) {
      const file = getSourceFile(snapshot, edge.importer)!;
      if (edge.typeQualifier !== undefined) chains = [{ path: edge.typeQualifier, end: 'use', line: edge.lines.start }];
      else if (edge.call !== undefined) chains = chainsOfCall(file, edge.call);
      else chains = chainsOfImport(file, local);
      cache.set(key, chains);
    }
    const label = edge.call !== undefined ? `import('${edge.specifier}')` : local;
    return classifyUsage(chains, members, label);
  };
}

/** `import ... from` and `export ... from` statements that resolve to a file in the repo. */
function staticEdges(file: SourceFile, path: string, resolve: Resolver): Edge[] {
  const edges: Edge[] = [];
  for (const declaration of file.getImportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    const target = resolve(path, specifier);
    if (target === undefined) continue;
    const bindings: Binding[] = [];
    const defaultImport = declaration.getDefaultImport();
    if (defaultImport) bindings.push({ imported: 'default', local: defaultImport.getText() });
    const namespaceImport = declaration.getNamespaceImport();
    if (namespaceImport) bindings.push({ imported: '*', local: namespaceImport.getText() });
    for (const named of declaration.getNamedImports()) {
      bindings.push({ imported: named.getName(), local: named.getAliasNode()?.getText() ?? named.getName() });
    }
    edges.push({ importer: path, target, specifier, kind: 'import', bindings, exportsAll: false, lines: linesOf(declaration) });
  }

  for (const declaration of file.getExportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    if (specifier === undefined) continue; // `export { a }` of a local name: not an edge
    const target = resolve(path, specifier);
    if (target === undefined) continue;
    const namespaceExport = declaration.getNamespaceExport();
    const named = declaration.getNamedExports();
    const bindings: Binding[] = namespaceExport
      ? [{ imported: '*', local: namespaceExport.getName() }]
      : named.map((n) => ({ imported: n.getName(), local: n.getAliasNode()?.getText() ?? n.getName() }));
    const exportsAll = !namespaceExport && named.length === 0;
    edges.push({ importer: path, target, specifier, kind: 're-export', bindings, exportsAll, lines: linesOf(declaration) });
  }
  edges.push(...importEqualsEdges(file, path, resolve));
  return [...edges, ...localReExports(file, path, edges)];
}

/**
 * `import B = require('./a')` takes the whole module under `B`, exactly like `import * as B`, so
 * the namespace analysis decides which exports it uses (decision #71). It also covers modules with
 * `export =`, whose names come from the merged namespace. `export import B = require('./a')`
 * publishes that namespace too, like `export * as B from`. `import B = A.C` (no require) is not a
 * module import. A path that doesn't resolve adds no edge, as for every other import.
 */
function importEqualsEdges(file: SourceFile, path: string, resolve: Resolver): Edge[] {
  const edges: Edge[] = [];
  for (const declaration of file.getStatements().filter(Node.isImportEqualsDeclaration)) {
    const reference = declaration.getModuleReference();
    if (!Node.isExternalModuleReference(reference)) continue;
    const expression = reference.getExpression();
    if (expression === undefined || !Node.isStringLiteral(expression)) continue;
    const specifier = expression.getLiteralText();
    const target = resolve(path, specifier);
    if (target === undefined) continue;
    const local = declaration.getName();
    const bindings = [{ imported: '*', local }];
    const lines = linesOf(declaration);
    edges.push({ importer: path, target, specifier, kind: 'import', bindings, exportsAll: false, lines });
    // It also binds `B` locally, like decision #44's `import { x }` + `export { x }`: the import
    // edge decides whether this file uses it, the re-export edge only carries the name on.
    if (declaration.isExported()) edges.push({ importer: path, target, specifier, kind: 're-export', bindings, exportsAll: false, lines, localReExport: true });
  }
  return edges;
}

/**
 * `import { jsx } from './base'` ... `export { jsx }`: publishes `jsx` just like
 * `export { jsx } from './base'` would, so it becomes a re-export edge too (decision #44).
 */
function localReExports(file: SourceFile, path: string, edges: Edge[]): Edge[] {
  const imported = new Map<string, { edge: Edge; binding: Binding }>();
  for (const edge of edges) {
    if (edge.kind !== 'import') continue;
    for (const binding of edge.bindings) imported.set(binding.local, { edge, binding });
  }
  const result: Edge[] = [];
  for (const declaration of file.getExportDeclarations()) {
    if (declaration.getModuleSpecifierValue() !== undefined) continue;
    for (const named of declaration.getNamedExports()) {
      const source = imported.get(named.getName());
      if (source === undefined) continue; // a name declared in this file: not an edge
      const exportedAs = named.getAliasNode()?.getText() ?? named.getName();
      result.push({
        importer: path,
        target: source.edge.target,
        specifier: source.edge.specifier,
        kind: 're-export',
        bindings: [{ imported: source.binding.imported, local: exportedAs }],
        exportsAll: false,
        lines: linesOf(declaration),
        localReExport: true,
      });
    }
  }
  return result;
}

/**
 * `import('x')` and `require('x')`. A literal path becomes a normal edge that uses the whole
 * module ('*'). Any other argument can't be followed statically and is recorded as untraced.
 */
function callEdges(file: SourceFile, path: string, resolve: Resolver): { edges: Edge[]; unresolvable: DynamicImport[] } {
  const edges: Edge[] = [];
  const unresolvable: DynamicImport[] = [];
  for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (!isImportOrRequire(call)) continue;
    const argument = call.getArguments()[0];
    if (argument === undefined) continue;
    if (Node.isStringLiteral(argument) || Node.isNoSubstitutionTemplateLiteral(argument)) {
      const specifier = argument.getLiteralText();
      const target = resolve(path, specifier);
      if (target === undefined) continue;
      const bindings = [{ imported: '*', local: '*' }];
      edges.push({ importer: path, target, specifier, kind: 'import', bindings, exportsAll: false, lines: linesOf(call), call: call.getStart() });
    } else {
      const dynamicImport: DynamicImport = { file: path, line: call.getStartLineNumber(), expression: expressionText(argument) };
      const prefix = staticPrefix(argument, path);
      if (prefix !== undefined) dynamicImport.prefix = prefix;
      unresolvable.push(dynamicImport);
    }
  }
  return { edges, unresolvable };
}

/**
 * `import('./a').X` used as a TYPE (an ImportTypeNode, not a call). A qualified one names its first
 * identifier, the way `import { X }` would; `typeof import('./a')` takes the whole module ('*').
 * The argument is always a string literal in a type, so nothing here is untraced (decision #64).
 */
function typeImportEdges(file: SourceFile, path: string, resolve: Resolver): Edge[] {
  const edges: Edge[] = [];
  for (const node of file.getDescendantsOfKind(SyntaxKind.ImportType)) {
    const argument = node.getArgument();
    if (!Node.isLiteralTypeNode(argument)) continue;
    const literal = argument.getLiteral();
    if (!Node.isStringLiteral(literal)) continue;
    const specifier = literal.getLiteralText();
    const target = resolve(path, specifier);
    if (target === undefined) continue;
    const names = node.getQualifier()?.getText().split('.').map((name) => name.trim()) ?? [];
    const first = names[0] ?? '*';
    const bindings = [{ imported: first, local: first }];
    const typeQualifier = names.slice(1);
    edges.push({ importer: path, target, specifier, kind: 'import', bindings, exportsAll: false, lines: linesOf(node), typeQualifier });
  }
  return edges;
}

function isImportOrRequire(call: CallExpression): boolean {
  const callee = call.getExpression();
  if (callee.getKind() === SyntaxKind.ImportKeyword) return true;
  return Node.isIdentifier(callee) && callee.getText() === 'require' && call.getArguments().length === 1;
}

/** `./plugins/${name}` -> 'src/plugins/' (relative to the importing file). Undefined if unknowable. */
function staticPrefix(argument: Node, importer: string): string | undefined {
  let literal: string | undefined;
  if (Node.isTemplateExpression(argument)) literal = argument.getHead().getLiteralText();
  if (Node.isBinaryExpression(argument) && argument.getOperatorToken().getKind() === SyntaxKind.PlusToken) {
    const left = argument.getLeft();
    if (Node.isStringLiteral(left)) literal = left.getLiteralText();
  }
  // Only relative prefixes can be mapped to a folder; aliases or packages could be anything.
  if (literal === undefined || !(literal.startsWith('./') || literal.startsWith('../'))) return undefined;
  const joined = posix.join(posix.dirname(importer), literal);
  return joined.startsWith('..') ? undefined : joined;
}

function expressionText(argument: Node): string {
  const text = argument.getText();
  return Node.isTemplateExpression(argument) ? text.slice(1, -1) : text;
}

/**
 * A barrel only passes names on (decisions #22, #66). Every statement is either:
 * - `export ... from '...'`, or
 * - an import whose bindings are all re-exported by a local `export { ... }`, or such an export.
 * With nothing else in the file, no statement can USE an imported name: zod's
 * `import * as z from './external'; export * from './external'; export { z, z as default };`
 */
function isBarrel(file: SourceFile): boolean {
  const statements = file.getStatements();
  if (statements.length === 0) return false;
  const reExported = new Set<string>();
  for (const statement of statements) {
    if (Node.isExportDeclaration(statement) && statement.getModuleSpecifier() === undefined) {
      statement.getNamedExports().forEach((named) => reExported.add(named.getName()));
    }
  }
  return statements.every((statement) => {
    if (Node.isExportDeclaration(statement)) {
      if (statement.getModuleSpecifier() !== undefined) return true;
      return statement.getNamedExports().length > 0 && statement.getNamedExports().every((named) => importedNames(file).has(named.getName()));
    }
    if (Node.isImportDeclaration(statement)) {
      const names = bindingNames(statement);
      return names.length > 0 && names.every((name) => reExported.has(name));
    }
    return false;
  });
}

function bindingNames(declaration: ImportDeclaration): string[] {
  return [
    declaration.getDefaultImport()?.getText(),
    declaration.getNamespaceImport()?.getText(),
    ...declaration.getNamedImports().map((named) => named.getAliasNode()?.getText() ?? named.getName()),
  ].filter((name): name is string => name !== undefined);
}

function importedNames(file: SourceFile): Set<string> {
  return new Set(file.getImportDeclarations().flatMap(bindingNames));
}

function linesOf(node: Node): LineRange {
  return { start: node.getStartLineNumber(), end: node.getEndLineNumber() };
}

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
