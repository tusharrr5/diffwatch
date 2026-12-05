// Turns a test-runner glob like `checks/**/*.check.ts` into a RegExp over repo-relative paths.
// Takes: one glob. Returns: a RegExp, or undefined if the glob uses syntax we don't support.
// Hand-written (no dependency) because test configs only use a small part of glob syntax.

/**
 * Supported: `**` (any number of folders, including none), `*` (anything but `/`), `?` (one
 * character but `/`), `{a,b}` (either), `[abc]` (one of). Extglobs such as `?(x)` or `+(a|b)`
 * return undefined: guessing their meaning could wrongly mark source files as tests.
 */
export function globToRegExp(glob: string): RegExp | undefined {
  if (/[?*+@!]\(/.test(glob)) return undefined;
  let pattern = '';
  let braceDepth = 0;
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (char === '*' && glob[i + 1] === '*') {
      // `**/` matches zero or more whole folders; a trailing `**` matches the rest of the path.
      const followedBySlash = glob[i + 2] === '/';
      pattern += followedBySlash ? '(?:.*/)?' : '.*';
      i += followedBySlash ? 2 : 1;
    } else if (char === '*') {
      pattern += '[^/]*';
    } else if (char === '?') {
      pattern += '[^/]';
    } else if (char === '{') {
      braceDepth++;
      pattern += '(?:';
    } else if (char === '}' && braceDepth > 0) {
      braceDepth--;
      pattern += ')';
    } else if (char === ',' && braceDepth > 0) {
      pattern += '|';
    } else if (char === '[') {
      const end = glob.indexOf(']', i);
      if (end === -1) return undefined;
      pattern += glob.slice(i, end + 1);
      i = end;
    } else {
      pattern += char.replace(/[.+^$()|\\]/g, '\\$&');
    }
  }
  return braceDepth === 0 ? new RegExp(`^${pattern}$`) : undefined;
}
