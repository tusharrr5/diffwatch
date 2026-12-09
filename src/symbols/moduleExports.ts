// Finds exports DiffWatch does not compare as contracts: CommonJS assignments (`module.exports = …`,
// `exports.x = …`) and TypeScript's `export =` (decision #73). Takes: a file's path and text.
// Returns: one entry per kind found (label and first line), so the report can name the blind spot.
import { ts } from 'ts-morph';

export type UncomparedExportForm = {
  label: 'module.exports' | 'export =';
  /** First line where the form appears. */
  line: number;
};

/**
 * Top-level statements only: an assignment inside a function may never run, and is not how a
 * module declares its exports. A file that declares its own `exports` or `module` variable is
 * not using CommonJS, so those assignments are not exports.
 */
export function uncomparedExportForms(path: string, text: string): UncomparedExportForm[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  const shadowed = declaresCommonJsName(file);
  const found = new Map<UncomparedExportForm['label'], number>();
  const note = (label: UncomparedExportForm['label'], node: ts.Node) => {
    if (!found.has(label)) found.set(label, file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
  };
  for (const statement of file.statements) {
    if (ts.isExportAssignment(statement) && statement.isExportEquals === true) note('export =', statement);
    if (!shadowed && ts.isExpressionStatement(statement) && isCommonJsAssignment(statement.expression)) note('module.exports', statement);
  }
  return [...found].map(([label, line]) => ({ label, line }));
}

/** `module.exports = …`, `module.exports.x = …`, `exports.x = …` (also inside `a = b = …` chains). */
function isCommonJsAssignment(expression: ts.Expression): boolean {
  if (!ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
  return isCommonJsTarget(expression.left) || isCommonJsAssignment(expression.right);
}

function isCommonJsTarget(node: ts.Expression): boolean {
  const text = rootPath(node);
  return text === 'module.exports' || text.startsWith('module.exports.') || text.startsWith('exports.');
}

/** `module.exports.x` -> "module.exports.x"; anything that isn't a plain property chain -> "". */
function rootPath(node: ts.Expression): string {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) {
    const left = rootPath(node.expression);
    return left === '' ? '' : `${left}.${node.name.text}`;
  }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
    const left = rootPath(node.expression);
    return left === '' ? '' : `${left}.${node.argumentExpression.text}`;
  }
  return '';
}

function declaresCommonJsName(file: ts.SourceFile): boolean {
  return file.statements.some(
    (statement) =>
      ts.isVariableStatement(statement) &&
      statement.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && (d.name.text === 'exports' || d.name.text === 'module')),
  );
}
