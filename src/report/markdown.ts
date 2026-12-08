// Markdown code spans that stay closed, whatever text goes in (audit finding A1).
// Takes: any text, often from the analyzed repo (a type, a path, an import expression). Returns: an
// inline code span. Reports are posted as PR comments, so repo text must never become Markdown.

/**
 * Wraps text in a CommonMark code span. Ordinary text gets single backticks, so reports without
 * unusual characters look exactly as before. Inside a span GitHub renders HTML, links and
 * @mentions as plain text, so only three things can break out, and each is handled:
 * - a backtick run: the fence is one backtick longer than the longest run inside;
 * - a line break: a blank line would end the paragraph, so control characters are shown as escapes;
 * - a space or backtick at either end: CommonMark strips or merges it, so a space pads both ends.
 */
export function code(text: string): string {
  const visible = text.replace(CONTROL, escapeControl);
  if (visible === '') return '` `';
  const longestRun = Math.max(0, ...(visible.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  const pad = needsPadding(visible) ? ' ' : '';
  return `${fence}${pad}${visible}${pad}${fence}`;
}

const CONTROL = /[\u0000-\u001f\u007f]/g;

function escapeControl(char: string): string {
  if (char === '\n') return '\\n';
  if (char === '\r') return '\\r';
  if (char === '\t') return '\\t';
  return `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
}

/** CommonMark strips one space from each end when both ends have one; a backtick at an end would join the fence. */
function needsPadding(text: string): boolean {
  if (text.startsWith('`') || text.endsWith('`')) return true;
  return text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '';
}
