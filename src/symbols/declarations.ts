// Lists the top-level declarations of one source file, split into exports and private helpers.
// Takes: a ts-morph SourceFile. Returns: each declaration's name, kind, nodes and line span.
// Line spans are what stage 2 matches against the changed line ranges from git.
import { Node, VariableDeclarationKind, type SourceFile } from 'ts-morph';
import type { LineRange, SymbolKind } from '../types.js';

export type Declaration = {
  /** Export name ('default' for a default export), or the local name for a helper. */
  name: string;
  /** The name used inside the file; differs from `name` for `export { a as b }` and defaults. */
  localName: string;
  kind: SymbolKind;
  /** Usually one node; several for function overloads or merged declarations. */
  nodes: Node[];
  /** First to last line of all its nodes, not counting the JSDoc comment above. */
  lines: LineRange;
};

export type FileDeclarations = {
  exports: Map<string, Declaration>;
  helpers: Map<string, Declaration>;
};

export function fileDeclarations(file: SourceFile): FileDeclarations {
  const exports = new Map<string, Declaration>();
  const exportedNodes = new Set<Node>();

  for (const [exportName, nodes] of file.getExportedDeclarations()) {
    // Re-exported declarations live in other files; this file only declares the local ones.
    const local = nodes.filter((node) => node.getSourceFile() === file);
    const declaration = makeDeclaration(exportName, local);
    if (declaration === undefined) continue;
    exports.set(exportName, declaration);
    local.forEach((node) => exportedNodes.add(node));
  }

  const helpers = new Map<string, Declaration>();
  for (const node of topLevelDeclarationNodes(file)) {
    if (exportedNodes.has(node)) continue;
    const name = localNameOf(node);
    const existing = helpers.get(name);
    const declaration = makeDeclaration(name, [...(existing?.nodes ?? []), node]);
    if (declaration !== undefined) helpers.set(name, declaration);
  }
  return { exports, helpers };
}

function makeDeclaration(name: string, nodes: Node[]): Declaration | undefined {
  const first = nodes[0];
  if (first === undefined) return undefined;
  const kind = kindOf(first);
  if (kind === undefined) return undefined; // e.g. namespaces: not analyzed in Phase 1
  return {
    name,
    localName: localNameOf(first) || name,
    kind,
    nodes,
    lines: {
      start: Math.min(...nodes.map((n) => n.getStartLineNumber())),
      end: Math.max(...nodes.map((n) => n.getEndLineNumber())),
    },
  };
}

/** Functions, classes, interfaces, type aliases, enums, and each variable in a `const a = 1, b = 2`. */
function topLevelDeclarationNodes(file: SourceFile): Node[] {
  return file.getStatements().flatMap((statement): Node[] => {
    if (Node.isVariableStatement(statement)) return statement.getDeclarations();
    return kindOf(statement) === undefined ? [] : [statement];
  });
}

function kindOf(node: Node): SymbolKind | undefined {
  if (Node.isFunctionDeclaration(node)) return 'function';
  if (Node.isClassDeclaration(node)) return 'class';
  if (Node.isInterfaceDeclaration(node)) return 'interface';
  if (Node.isTypeAliasDeclaration(node)) return 'type';
  if (Node.isEnumDeclaration(node)) return 'enum';
  if (Node.isVariableDeclaration(node)) {
    const isConst = node.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const;
    return isConst ? 'const' : 'variable';
  }
  if (Node.isExpression(node)) return 'const'; // `export default <expression>`
  return undefined;
}

function localNameOf(node: Node): string {
  return Node.hasName(node) ? node.getName() : '';
}

/** True if any line of `lines` falls inside any of `ranges`. */
export function overlaps(lines: LineRange, ranges: LineRange[]): boolean {
  return ranges.some((range) => range.start <= lines.end && range.end >= lines.start);
}
