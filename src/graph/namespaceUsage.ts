// Namespace usage (decision #65): does a file that takes a whole module actually reach one export?
// Takes: a SourceFile and a binding (an import's local name, or an `import()`/`require()` call).
// Returns: its access chains (`A.core.memoizer` -> ['core', 'memoizer']) and, for a member path,
// one of confirmed / potential / whole-module / unresolved, or undefined when no access reaches it.
import { Node, SyntaxKind, type ObjectBindingPattern, type SourceFile } from 'ts-morph';
import { code } from '../report/markdown.js';

/**
 * How a file that reaches an export relates to it (decisions #65, #72): `confirmed` uses it;
 * `re-exports` passes it on without using it here (certain exposure, not uncertainty); the rest are
 * uses DiffWatch can't confirm.
 */
export type Usage = 'confirmed' | 're-exports' | 'potential' | 'whole-module' | 'unresolved';
export type UsageResult = { usage: Usage; detail?: string };

/**
 * One way the binding is used. `path` is the static member chain read from it.
 * - reached:  the chain ends there (`A.x;`, `const { x } = A`): only a chain that reaches the export counts
 * - use:      the value at the end of the chain goes somewhere we don't follow (an argument, a return,
 *             an object, a spread...): if the chain stops short of the export, the export may escape with it
 * - dynamic:  the next member is chosen at run time (`A[key]`)
 * - too-deep: more aliases than we follow
 */
export type AccessChain = { path: string[]; end: 'reached' | 'use' | 'dynamic' | 'too-deep'; line: number };

/** Aliases followed (`const B = A; const C = B; ...`) before giving up as unresolved. */
const MAX_ALIAS_DEPTH = 4;

/** Chains of the module-level import binding `local` (default, namespace or named). */
export function chainsOfImport(file: SourceFile, local: string): AccessChain[] {
  const declaration = importIdentifier(file, local);
  if (declaration === undefined) return [{ path: [], end: 'too-deep', line: 1 }];
  return chainsOfIdentifier(declaration, [], 0);
}

/**
 * Chains of the module returned by the `import()` or `require()` call starting at `start`.
 * An `import()` that isn't awaited is a Promise handed on (`.then(...)`): the module escapes whole.
 */
export function chainsOfCall(file: SourceFile, start: number): AccessChain[] {
  // `import('./a').then(...)`: the outer `.then` call starts at the same place, so match the callee too.
  const call = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((c) => c.getStart() === start && (c.getExpression().getKind() === SyntaxKind.ImportKeyword || c.getExpression().getText() === 'require'));
  if (call === undefined) return [{ path: [], end: 'too-deep', line: 1 }];
  if (call.getExpression().getKind() !== SyntaxKind.ImportKeyword) return chainsFrom(call, [], 0);
  const awaited = outermost(call).getParent();
  if (Node.isAwaitExpression(awaited)) return chainsFrom(awaited, [], 0);
  if (Node.isExpressionStatement(outermost(call).getParent())) return [];
  return [{ path: [], end: 'use', line: call.getStartLineNumber() }];
}

/**
 * Classifies a binding's chains for one export, reached as `members` from the binding
 * (`A.core.memoizer` -> ['core', 'memoizer']). Undefined: no chain reaches the export.
 * `label` names the binding in the detail text.
 */
export function classifyUsage(chains: AccessChain[], members: string[], label: string): UsageResult | undefined {
  let best: { rank: number; result: UsageResult } | undefined;
  const offer = (rank: number, result: UsageResult) => {
    if (best === undefined || rank < best.rank) best = { rank, result };
  };
  for (const chain of chains) {
    const shared = Math.min(chain.path.length, members.length);
    if (!chain.path.slice(0, shared).every((name, i) => name === members[i])) continue; // another member
    if (chain.path.length >= members.length) return { usage: 'confirmed' };
    const at = `${[label, ...chain.path].join('.')}`;
    if (chain.end === 'use' && chain.path.length === 0) {
      offer(1, { usage: 'whole-module', detail: `the namespace ${code(label)} is used as a whole at line ${chain.line}, so any of its exports may be used` });
    } else if (chain.end === 'use') {
      offer(0, { usage: 'potential', detail: `${code(at)}, which contains it, is used as a whole at line ${chain.line}` });
    } else if (chain.end === 'dynamic') {
      offer(2, { usage: 'unresolved', detail: `${code(`${at}[…]`)} at line ${chain.line} reads a member chosen at run time` });
    } else if (chain.end === 'too-deep') {
      offer(2, { usage: 'unresolved', detail: `${code(at)} is passed through more aliases than DiffWatch follows (line ${chain.line})` });
    }
    // 'reached' short of the export (`const { ns } = I;` or `I.ns;`): only the later uses decide.
  }
  return best?.result;
}

function importIdentifier(file: SourceFile, local: string): Node | undefined {
  for (const declaration of file.getImportDeclarations()) {
    const candidates = [
      declaration.getDefaultImport(),
      declaration.getNamespaceImport(),
      ...declaration.getNamedImports().map((named) => named.getAliasNode() ?? named.getNameNode()),
    ];
    const found = candidates.find((node) => node?.getText() === local);
    if (found !== undefined) return found;
  }
  // `import B = require('./a')` (decision #71).
  for (const declaration of file.getStatements().filter(Node.isImportEqualsDeclaration)) {
    if (declaration.getName() === local) return declaration.getNameNode();
  }
  return undefined;
}

/** Every chain that starts at a use of the identifier declared by `declaration`. */
function chainsOfIdentifier(declaration: Node, prefix: string[], depth: number): AccessChain[] {
  if (depth > MAX_ALIAS_DEPTH) return [{ path: prefix, end: 'too-deep', line: declaration.getStartLineNumber() }];
  // An alias (`const e = A.x`, `export const e: T = A.x`) reads `A.x` where it is declared, whether
  // or not `e` is used later: removing `x` breaks this line. 'reached' counts only when the path
  // already covers the export; an alias of a namespace (`const core = z.core`) is decided by its uses.
  const declared: AccessChain[] = prefix.length > 0 ? [{ path: prefix, end: 'reached', line: declaration.getStartLineNumber() }] : [];
  return [
    ...declared,
    ...occurrences(declaration).flatMap((occurrence) =>
      Node.isShorthandPropertyAssignment(occurrence.getParent())
        ? [{ path: prefix, end: 'use' as const, line: occurrence.getStartLineNumber() }] // `{ A }` stores it
        : chainsFrom(occurrence, prefix, depth),
    ),
  ];
}

/**
 * Uses of the identifier declared by `declaration`, compared by SYMBOL so a parameter or local of
 * the same name (lexical shadowing) is not mistaken for it. Re-exports (`export { A }`) are left to
 * the graph, which follows them as edges (decision #44).
 */
function occurrences(declaration: Node): Node[] {
  const file = declaration.getSourceFile();
  const symbol = declaration.getSymbol();
  if (symbol === undefined) return [];
  const checker = file.getProject().getTypeChecker().compilerObject;
  const text = declaration.getText();
  return file.getDescendantsOfKind(SyntaxKind.Identifier).filter((identifier) => {
    if (identifier === declaration || identifier.getText() !== text) return false;
    if (identifier.getFirstAncestorByKind(SyntaxKind.ExportSpecifier) !== undefined) return false;
    const parent = identifier.getParent();
    const found = Node.isShorthandPropertyAssignment(parent)
      ? checker.getShorthandAssignmentValueSymbol(parent.compilerNode)
      : identifier.getSymbol()?.compilerSymbol;
    return found === symbol.compilerSymbol;
  });
}

/** Wrappers that don't change the value: `(A)`, `A!`, `A as X`, `A satisfies X`, `<X>A`. */
function outermost(node: Node): Node {
  let current = node;
  for (;;) {
    const parent = current.getParent();
    const wraps =
      Node.isParenthesizedExpression(parent) || Node.isNonNullExpression(parent) || Node.isAsExpression(parent) ||
      Node.isSatisfiesExpression(parent) || Node.isTypeAssertion(parent);
    if (!wraps) return current;
    current = parent;
  }
}

/** Follows member accesses up from `node`, then decides what happens to the value at the end. */
function chainsFrom(node: Node, prefix: string[], depth: number): AccessChain[] {
  const path = [...prefix];
  let current = outermost(node);
  for (;;) {
    const parent = current.getParent();
    if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === current) {
      path.push(parent.getName());
    } else if (Node.isQualifiedName(parent) && parent.getLeft() === current) {
      path.push(parent.getRight().getText());
    } else if (Node.isElementAccessExpression(parent) && parent.getExpression() === current) {
      const argument = parent.getArgumentExpression();
      if (!(Node.isStringLiteral(argument) || Node.isNoSubstitutionTemplateLiteral(argument))) {
        return [{ path, end: 'dynamic', line: parent.getStartLineNumber() }];
      }
      path.push(argument.getLiteralText());
    } else {
      break;
    }
    current = outermost(parent);
  }

  const line = current.getStartLineNumber();
  const parent = current.getParent();
  if (Node.isExpressionStatement(parent)) return [{ path, end: 'reached', line }]; // value discarded
  if (Node.isVariableDeclaration(parent) && parent.getInitializer() === current) {
    const name = parent.getNameNode();
    if (Node.isIdentifier(name)) return chainsOfIdentifier(name, path, depth + 1); // an alias
    if (Node.isObjectBindingPattern(name)) return destructured(name, path, depth + 1);
  }
  // `typeof A.x` (a type query) and every other context: the value at the end is used.
  // When the chain already reached the export, that's a confirmed use; when it stops short,
  // what contains the export escapes (classifyUsage tells the two apart).
  return [{ path, end: 'use', line }];
}

/** `const { x, y: renamed, ns: { x: deep }, ...rest } = A` */
function destructured(pattern: ObjectBindingPattern, prefix: string[], depth: number): AccessChain[] {
  const chains: AccessChain[] = [];
  for (const element of pattern.getElements()) {
    const line = element.getStartLineNumber();
    if (element.getDotDotDotToken() !== undefined) {
      chains.push({ path: prefix, end: 'use', line }); // `...rest` holds every member not named here
      continue;
    }
    const key = keyOf(element.getPropertyNameNode() ?? element.getNameNode());
    if (key === undefined) {
      chains.push({ path: prefix, end: 'dynamic', line });
      continue;
    }
    const path = [...prefix, key];
    const name = element.getNameNode();
    // Naming a member in a pattern reaches it, like a named import does, used or not.
    chains.push({ path, end: 'reached', line });
    if (Node.isIdentifier(name)) chains.push(...chainsOfIdentifier(name, path, depth));
    else if (Node.isObjectBindingPattern(name)) chains.push(...destructured(name, path, depth + 1));
    else chains.push({ path, end: 'use', line }); // an array pattern
  }
  return chains;
}

/** A static property key: `x`, `'x'`, `["x"]`; undefined for a computed one. */
function keyOf(node: Node): string | undefined {
  if (Node.isIdentifier(node)) return node.getText();
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node) || Node.isNumericLiteral(node)) return node.getLiteralText();
  if (Node.isComputedPropertyName(node)) {
    const expression = node.getExpression();
    if (Node.isStringLiteral(expression) || Node.isNoSubstitutionTemplateLiteral(expression)) return expression.getLiteralText();
  }
  return undefined;
}
