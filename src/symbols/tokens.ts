// Turns a declaration into its list of code tokens, ignoring comments and whitespace.
// Takes: ts-morph nodes. Returns: a string[] of token texts.
// Two versions with equal token lists mean the same code, even if formatting or comments differ.
import { ts, type Node } from 'ts-morph';

export function codeTokens(nodes: Node[]): string[] {
  const tokens: string[] = [];
  for (const node of nodes) collect(node.compilerNode, node.getSourceFile().compilerNode, tokens);
  return tokens;
}

/** True if the two declarations differ in anything other than comments and whitespace. */
export function codeDiffers(a: Node[], b: Node[]): boolean {
  const left = codeTokens(a);
  const right = codeTokens(b);
  return left.length !== right.length || left.some((token, i) => token !== right[i]);
}

// Leaf nodes of the syntax tree are tokens; comments and whitespace are not in the tree at all
// ("trivia"), except JSDoc comments, which TypeScript attaches as nodes and we skip here.
function collect(node: ts.Node, sourceFile: ts.SourceFile, out: string[]): void {
  if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
  const children = node.getChildren(sourceFile);
  if (children.length === 0) {
    out.push(node.getText(sourceFile));
    return;
  }
  for (const child of children) collect(child, sourceFile, out);
}
