// Finds `declare global { ... }` and `declare module 'x' { ... }` blocks: code that adds to types
// declared somewhere else (decision #32). Takes: a file's path and text.
// Returns: each block's label and lines, whether the file is a script, or the text with the blocks blanked out.
import { ts } from 'ts-morph';
import type { LineRange } from '../types.js';

export type Augmentation = {
  /** How the block starts, e.g. "declare global" or "declare module './registry'". */
  label: string;
  lines: LineRange;
};

/** Top-level augmentation blocks only: that's the only place TypeScript allows them. */
export function findAugmentations(path: string, text: string): Augmentation[] {
  const file = parse(path, text);
  const found: Augmentation[] = [];
  for (const statement of file.statements) {
    const label = augmentationLabel(statement);
    if (label === undefined) continue;
    found.push({ label, lines: linesOf(file, statement) });
  }
  return found;
}

/**
 * A script (no top-level import/export) puts every declaration in the global scope.
 * A second copy of it in the same program would declare everything twice.
 */
export function isScript(path: string, text: string): boolean {
  return !ts.isExternalModule(parse(path, text));
}

/**
 * The text with every augmentation block replaced by spaces. Line breaks are kept, so line
 * numbers don't move. Used for the base copy in the head program: a copy that still augmented
 * other files would merge OLD members into the HEAD types and hide their removal.
 */
export function withoutAugmentations(path: string, text: string): string {
  const file = parse(path, text);
  let result = text;
  for (const statement of file.statements) {
    if (augmentationLabel(statement) === undefined) continue;
    const start = statement.getStart(file);
    const blank = text.slice(start, statement.end).replace(/[^\n]/g, ' ');
    result = result.slice(0, start) + blank + result.slice(statement.end);
  }
  return result;
}

function augmentationLabel(statement: ts.Statement): string | undefined {
  if (!ts.isModuleDeclaration(statement)) return undefined;
  if (statement.flags & ts.NodeFlags.GlobalAugmentation) return 'declare global';
  // `declare module 'x'` has a string name; `namespace X` (an identifier) stays in this file.
  return ts.isStringLiteral(statement.name) ? `declare module '${statement.name.text}'` : undefined;
}

function linesOf(file: ts.SourceFile, node: ts.Node): LineRange {
  const line = (position: number) => file.getLineAndCharacterOfPosition(position).line + 1;
  return { start: line(node.getStart(file)), end: line(node.end) };
}

function parse(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
}
