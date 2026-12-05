// Extracts the public "shape" of one exported declaration using the TypeScript type checker.
// Takes: a Declaration from stage 2. Returns: a Signature (function / object / value) and its text.
// Types are printed relative to the declaring file, so `User` prints as `User`, not `import("...").User`.
import {
  Node,
  ts,
  type ArrowFunction,
  type FunctionDeclaration,
  type FunctionExpression,
  type Symbol as TsSymbol,
} from 'ts-morph';
import type { Declaration } from '../symbols/declarations.js';

export type Param = { name: string; type: string; optional: boolean; rest: boolean };
export type Member = { name: string; type: string; optional: boolean };

export type Signature =
  | { kind: 'function'; params: Param[]; returnType: string }
  | { kind: 'object'; members: Member[] }
  | { kind: 'value'; type: string };

export function signatureOf(declaration: Declaration): Signature {
  const node = declaration.nodes[0]!;
  // Overloaded functions have several public signatures; Phase 1 compares them as one type.
  if (declaration.nodes.length > 1) return valueSignature(node);

  if (Node.isFunctionDeclaration(node)) return functionSignature(node);
  if (Node.isVariableDeclaration(node)) {
    const init = node.getInitializer();
    // An explicit annotation (`const f: Handler = ...`) is the contract, not the function behind it.
    const isPlainFunction = !node.getTypeNode() && (Node.isArrowFunction(init) || Node.isFunctionExpression(init));
    return isPlainFunction ? functionSignature(init) : valueSignature(node);
  }
  if (Node.isInterfaceDeclaration(node)) return { kind: 'object', members: propertyMembers(node) };
  if (Node.isTypeAliasDeclaration(node)) {
    const typeNode = node.getTypeNodeOrThrow();
    if (Node.isTypeLiteral(typeNode)) return { kind: 'object', members: propertyMembers(node) };
    // InTypeAlias prints the aliased type itself (`string | number`) instead of the alias name.
    return { kind: 'value', type: typeNode.getType().getText(node, ts.TypeFormatFlags.InTypeAlias) };
  }
  if (Node.isClassDeclaration(node)) return { kind: 'object', members: propertyMembers(node, true) };
  if (Node.isEnumDeclaration(node)) {
    const members = node.getMembers().map((m) => ({ name: m.getName(), type: String(m.getValue()), optional: false }));
    return { kind: 'object', members };
  }
  return valueSignature(node);
}

export function printSignature(signature: Signature): string {
  switch (signature.kind) {
    case 'function': {
      const params = signature.params.map(
        (p) => `${p.rest ? '...' : ''}${p.name}${p.optional && !p.rest ? '?' : ''}: ${p.type}`,
      );
      return `(${params.join(', ')}) => ${signature.returnType}`;
    }
    case 'object':
      return signature.members.length === 0 ? '{}' : `{ ${signature.members.map(printMember).join('; ')} }`;
    case 'value':
      return signature.type;
  }
}

export function printMember(member: Member): string {
  return `${member.name}${member.optional ? '?' : ''}: ${member.type}`;
}

type FunctionLike = FunctionDeclaration | ArrowFunction | FunctionExpression;

function functionSignature(fn: FunctionLike): Signature {
  const params = fn.getParameters().map((param) => {
    // Use the written annotation when there is one: for `x?: string` the checker would
    // otherwise report `string | undefined`, mixing optionality into the type.
    const typeNode = param.getTypeNode();
    const type = (typeNode ? typeNode.getType() : param.getType()).getText(fn);
    return { name: param.getName(), type, optional: param.isOptional(), rest: param.isRestParameter() };
  });
  return { kind: 'function', params, returnType: fn.getReturnType().getText(fn) };
}

function valueSignature(node: Node): Signature {
  return { kind: 'value', type: node.getType().getText(node) };
}

/** Properties of an interface, type literal or class (classes: public instance members only). */
function propertyMembers(node: Node, publicOnly = false): Member[] {
  return node
    .getType()
    .getProperties()
    .filter((property) => !publicOnly || isPublic(property))
    .map((property) => ({
      name: property.getName(),
      type: memberType(property, node),
      optional: property.isOptional(),
    }));
}

function memberType(property: TsSymbol, enclosing: Node): string {
  const declaration = property.getDeclarations()[0];
  if (Node.isPropertySignature(declaration) || Node.isPropertyDeclaration(declaration)) {
    const typeNode = declaration.getTypeNode();
    if (typeNode) return typeNode.getType().getText(enclosing);
  }
  return property.getTypeAtLocation(enclosing).getText(enclosing);
}

function isPublic(property: TsSymbol): boolean {
  const declaration = property.getDeclarations()[0];
  if (declaration === undefined || !Node.isModifierable(declaration)) return true;
  return !declaration.hasModifier(ts.SyntaxKind.PrivateKeyword) && !declaration.hasModifier(ts.SyntaxKind.ProtectedKeyword)
    && !property.getName().startsWith('#');
}
