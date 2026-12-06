// Extracts the public "shape" of one exported declaration using the TypeScript type checker.
// Takes: a Declaration from stage 2. Returns: a Signature (function / object / value) and its text.
// Types are printed relative to the declaring file, so `User` prints as `User`, not `import("...").User`.
// Anything callable is read from the checker's call signature, never from how it is written (decision #29).
import { Node, ts, type Signature as TsSignature, type Symbol as TsSymbol, type Type } from 'ts-morph';
import type { Declaration } from '../symbols/declarations.js';

/**
 * `typeRef` is the checker's type behind the printed `type`. Text decides WHETHER something
 * changed; the type lets variance.ts ask HOW (widened or narrowed). Only comparable inside
 * one program, so stage 3 takes it from the base copy in the head program (decision #30).
 */
export type Param = { name: string; type: string; optional: boolean; rest: boolean; typeRef?: ts.Type };
export type Member = { name: string; type: string; optional: boolean; typeRef?: ts.Type };

export type Signature =
  | { kind: 'function'; params: Param[]; returnType: string; returnTypeRef?: ts.Type }
  | { kind: 'object'; members: Member[] }
  | { kind: 'value'; type: string; typeRef?: ts.Type };

export function signatureOf(declaration: Declaration): Signature {
  const node = declaration.nodes[0]!;
  // Overloads (or merged declarations) are compared as one type: the list of call signatures.
  if (declaration.nodes.length > 1) return overloadSignature(node);

  if (Node.isInterfaceDeclaration(node)) return { kind: 'object', members: propertyMembers(node) };
  if (Node.isTypeAliasDeclaration(node) && Node.isTypeLiteral(node.getTypeNodeOrThrow())) {
    return { kind: 'object', members: propertyMembers(node) };
  }
  // Functions, `const f = () => ...`, `const f: Handler = ...` and `type Hook = (state) => void`
  // all have exactly one call signature in the checker, however they are written.
  if (!Node.isClassDeclaration(node) && !Node.isEnumDeclaration(node)) {
    const call = singleCallSignature(node);
    if (call !== undefined) return functionSignature(call, node);
  }
  if (Node.isTypeAliasDeclaration(node)) {
    // InTypeAlias prints the aliased type itself (`string | number`) instead of the alias name.
    const type = node.getTypeNodeOrThrow().getType();
    return { kind: 'value', type: typeText(type, node, ts.TypeFormatFlags.InTypeAlias), typeRef: type.compilerType };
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

/**
 * ts-morph's default flags for `Type.getText()`, plus UseAliasDefinedOutsideCurrentScope: a type
 * that IS an alias (`KyRequest`) prints by its name instead of expanded, even when the alias is
 * only reachable through an import or a re-export (decision #36). Used for every printed type.
 */
const TYPE_FORMAT =
  ts.TypeFormatFlags.UseTypeOfFunction | ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.UseFullyQualifiedType | ts.TypeFormatFlags.WriteTypeArgumentsOfSignature |
  ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

/** Every type DiffWatch prints goes through here, so they all read the same way. */
function typeText(type: Type, enclosing: Node, extraFlags = ts.TypeFormatFlags.None): string {
  return type.getText(enclosing, TYPE_FORMAT | extraFlags);
}

/**
 * The one call signature of a plain callable, or undefined. Overloads (several signatures) and
 * callables that also have properties (`fn.displayName = ...`) are compared as one type instead.
 */
function singleCallSignature(node: Node): TsSignature | undefined {
  const type = node.getType();
  const signatures = type.getCallSignatures();
  return signatures.length === 1 && type.getProperties().length === 0 ? signatures[0] : undefined;
}

/** `enclosing` is the exported declaration: types print relative to it. */
function functionSignature(signature: TsSignature, enclosing: Node): Signature {
  const params = signature.getParameters().map((symbol) => {
    const declaration = symbol.getValueDeclaration();
    if (!Node.isParameterDeclaration(declaration)) {
      const type = symbol.getTypeAtLocation(enclosing);
      return { name: symbol.getName(), type: typeText(type, enclosing), optional: false, rest: false, typeRef: type.compilerType };
    }
    // Use the written annotation when there is one: for `x?: string` the checker would
    // otherwise report `string | undefined`, mixing optionality into the type.
    const typeNode = declaration.getTypeNode();
    const type = typeNode ? typeNode.getType() : declaration.getType();
    return {
      name: symbol.getName(),
      type: typeText(type, enclosing),
      optional: declaration.isOptional(),
      rest: declaration.isRestParameter(),
      typeRef: type.compilerType,
    };
  });
  const { text, typeRef } = returnTypeOf(signature, enclosing);
  return { kind: 'function', params, returnType: text, ...(typeRef !== undefined && { returnTypeRef: typeRef }) };
}

/**
 * `value is A | B` for a type guard: its return type alone is just `boolean`, which would hide
 * a widened or narrowed predicate. Same for `asserts value is A`.
 */
function returnTypeOf(signature: TsSignature, enclosing: Node): { text: string; typeRef?: ts.Type } {
  const checker = enclosing.getProject().getTypeChecker().compilerObject;
  const predicate = checker.getTypePredicateOfSignature(signature.compilerSignature);
  if (predicate !== undefined) {
    // For variance, a guard's "return type" is the type it narrows to (`asserts x` has none).
    const text = checker.typePredicateToString(predicate, enclosing.compilerNode, TYPE_FORMAT);
    return predicate.type === undefined ? { text } : { text, typeRef: predicate.type };
  }
  const type = signature.getReturnType();
  return { text: typeText(type, enclosing), typeRef: type.compilerType };
}

/** `{ (a: string) => string; (a: number) => number }`: each overload, printed like a function. */
function overloadSignature(node: Node): Signature {
  const signatures = node.getType().getCallSignatures();
  if (signatures.length < 2) return valueSignature(node);
  const printed = signatures.map((signature) => printSignature(functionSignature(signature, node)));
  return { kind: 'value', type: `{ ${printed.join('; ')} }`, typeRef: node.getType().compilerType };
}

function valueSignature(node: Node): Signature {
  const type = node.getType();
  return { kind: 'value', type: typeText(type, node), typeRef: type.compilerType };
}

/**
 * Properties of an interface, type literal or class (classes: public instance members only).
 * A callable object type (`{ (url: string): Response; get: ... }`) also gets one `(call)`
 * member per call signature, so a changed call isn't hidden behind unchanged properties.
 */
function propertyMembers(node: Node, publicOnly = false): Member[] {
  const type = node.getType();
  const calls = Node.isClassDeclaration(node) ? [] : type.getCallSignatures();
  const callMembers = calls.map((signature, i) => ({
    name: calls.length === 1 ? '(call)' : `(call ${i + 1})`,
    type: printSignature(functionSignature(signature, node)),
    optional: false,
    // No typeRef: TypeScript has no public API to turn one signature into a function type,
    // so a changed `(call)` keeps its rule's fixed severity.
  }));
  return [...callMembers, ...type
    .getProperties()
    .filter((property) => !publicOnly || isPublic(property))
    .map((property) => {
      const type = memberType(property, node);
      return { name: property.getName(), type: typeText(type, node), optional: property.isOptional(), typeRef: type.compilerType };
    })];
}

/** The written annotation when there is one (so `x?: string` isn't `string | undefined`), else the checker's type. */
function memberType(property: TsSymbol, enclosing: Node) {
  const declaration = property.getDeclarations()[0];
  if (Node.isPropertySignature(declaration) || Node.isPropertyDeclaration(declaration)) {
    const typeNode = declaration.getTypeNode();
    if (typeNode) return typeNode.getType();
  }
  return property.getTypeAtLocation(enclosing);
}


function isPublic(property: TsSymbol): boolean {
  const declaration = property.getDeclarations()[0];
  if (declaration === undefined || !Node.isModifierable(declaration)) return true;
  return !declaration.hasModifier(ts.SyntaxKind.PrivateKeyword) && !declaration.hasModifier(ts.SyntaxKind.ProtectedKeyword)
    && !property.getName().startsWith('#');
}
