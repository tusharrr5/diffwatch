// Works out which way data flows through each exported type: does code outside pass it IN
// (options, parameters) or read it OUT (return values, what a callback receives)?
// Takes: the base Snapshot and isTest. Returns: a PolarityMap from type declarations to directions.
// One walk over the written type annotations of exported values; the checker only resolves names.
import { Node, ts, type ParameterDeclaration } from 'ts-morph';
import type { IsTest } from '../repo/testFiles.js';
import { getSourceFile, type Snapshot } from '../repo/snapshot.js';
import { fileDeclarations, type Declaration } from '../symbols/declarations.js';

export type Direction = 'in' | 'out';
/** 'unknown': the repo's own exported API never mentions the type, so we can't tell. */
export type Polarity = Direction | 'both' | 'unknown';

/** Keyed by the compiler node of an interface / type alias / class declaration (base program). */
export type PolarityMap = Map<ts.Node, Set<Direction>>;

/**
 * Seeds: every exported value (function, const, class) of every non-test file is an OUTPUT:
 * code outside receives it. From there, a function parameter flips the direction (the caller
 * supplies it) and a return type keeps it; a named type inherits the direction of every place
 * it is used, and its own members and `extends` get that direction too (decision #30).
 */
export function computePolarity(snapshot: Snapshot, isTest: IsTest): PolarityMap {
  const map: PolarityMap = new Map();
  const queue: [Node, Direction][] = [];
  const mark = (declaration: Node, direction: Direction) => {
    const set = map.get(declaration.compilerNode) ?? new Set<Direction>();
    if (set.has(direction)) return;
    set.add(direction);
    map.set(declaration.compilerNode, set);
    queue.push([declaration, direction]);
  };
  const walker = new Walker(mark);

  for (const path of snapshot.codeFiles) {
    if (isTest(path)) continue;
    for (const declaration of fileDeclarations(getSourceFile(snapshot, path)!).exports.values()) {
      if (['function', 'const', 'variable', 'class'].includes(declaration.kind)) {
        declaration.nodes.forEach((node) => walker.value(node, 'out'));
      }
    }
  }
  // Each declaration enters the queue at most twice (once per direction), so this ends.
  while (queue.length > 0) {
    const [declaration, direction] = queue.shift()!;
    walker.typeDeclaration(declaration, direction);
  }
  return map;
}

/** The polarity of one export (base side). Values are outputs; enums keep fixed severities. */
export function polarityOf(map: PolarityMap, declaration: Declaration): Polarity {
  if (declaration.kind === 'enum') return 'unknown';
  const directions = new Set<Direction>();
  if (declaration.kind !== 'interface' && declaration.kind !== 'type') directions.add('out');
  for (const node of declaration.nodes) map.get(node.compilerNode)?.forEach((d) => directions.add(d));
  if (directions.size === 2) return 'both';
  return [...directions][0] ?? 'unknown';
}

export function flip(polarity: Polarity): Polarity {
  return polarity === 'in' ? 'out' : polarity === 'out' ? 'in' : polarity;
}

const flipDirection = (direction: Direction): Direction => (direction === 'in' ? 'out' : 'in');

class Walker {
  constructor(private readonly mark: (declaration: Node, direction: Direction) => void) {}

  /** An exported value, or a class used as a type: what code outside sees of it. */
  value(node: Node, direction: Direction): void {
    if (Node.isFunctionDeclaration(node) || Node.isArrowFunction(node) || Node.isFunctionExpression(node)) {
      this.signature(node.getParameters(), node.getReturnTypeNode(), direction);
    } else if (Node.isVariableDeclaration(node)) {
      const typeNode = node.getTypeNode();
      const init = node.getInitializer();
      if (typeNode) this.type(typeNode, direction);
      else if (Node.isArrowFunction(init) || Node.isFunctionExpression(init)) this.value(init, direction);
    } else if (Node.isClassDeclaration(node)) {
      for (const member of node.getMembers()) {
        if (isHidden(member)) continue; // private/protected members aren't part of the contract
        if (Node.isPropertyDeclaration(member)) {
          const typeNode = member.getTypeNode();
          if (typeNode) this.type(typeNode, direction);
        } else if (Node.isMethodDeclaration(member) || Node.isConstructorDeclaration(member)) {
          this.signature(member.getParameters(), Node.isMethodDeclaration(member) ? member.getReturnTypeNode() : undefined, direction);
        }
      }
    }
  }

  /** A named type reached in `direction`: its body (and what it extends) is used the same way. */
  typeDeclaration(declaration: Node, direction: Direction): void {
    if (Node.isInterfaceDeclaration(declaration)) {
      declaration.getMembers().forEach((member) => this.type(member, direction));
      for (const heritage of declaration.getExtends()) this.type(heritage, direction);
    } else if (Node.isTypeAliasDeclaration(declaration)) {
      const typeNode = declaration.getTypeNode();
      if (typeNode) this.type(typeNode, direction);
    } else if (Node.isClassDeclaration(declaration)) {
      this.value(declaration, direction);
    }
  }

  private signature(params: ParameterDeclaration[], returnType: Node | undefined, direction: Direction): void {
    for (const param of params) {
      const typeNode = param.getTypeNode();
      if (typeNode) this.type(typeNode, flipDirection(direction)); // the caller supplies arguments
    }
    if (returnType) this.type(returnType, direction);
  }

  /** Any type syntax. Generic type arguments keep the direction (an approximation: decision #30). */
  private type(node: Node, direction: Direction): void {
    if (Node.isTypeReference(node) || Node.isExpressionWithTypeArguments(node)) {
      const name = Node.isTypeReference(node) ? node.getTypeName() : node.getExpression();
      this.namedType(name, direction);
      node.getTypeArguments().forEach((argument) => this.type(argument, direction));
      return;
    }
    if (
      Node.isFunctionTypeNode(node) || Node.isConstructorTypeNode(node) || Node.isMethodSignature(node) ||
      Node.isCallSignatureDeclaration(node) || Node.isConstructSignatureDeclaration(node)
    ) {
      this.signature(node.getParameters(), node.getReturnTypeNode(), direction);
      return;
    }
    node.forEachChild((child) => this.type(child, direction));
  }

  private namedType(name: Node, direction: Direction): void {
    let symbol = name.getSymbol();
    if (symbol?.isAlias()) symbol = symbol.getAliasedSymbol(); // follow imports and re-exports
    for (const declaration of symbol?.getDeclarations() ?? []) {
      if (Node.isInterfaceDeclaration(declaration) || Node.isTypeAliasDeclaration(declaration) || Node.isClassDeclaration(declaration)) {
        this.mark(declaration, direction);
      }
    }
  }
}

function isHidden(member: Node): boolean {
  if (!Node.isModifierable(member)) return false;
  return member.hasModifier(ts.SyntaxKind.PrivateKeyword) || member.hasModifier(ts.SyntaxKind.ProtectedKeyword);
}
