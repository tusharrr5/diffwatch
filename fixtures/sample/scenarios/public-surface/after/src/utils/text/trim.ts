// Nested one folder down: Node's `*` in a subpath pattern matches across `/`, so this is public too.

/** Removes every space. */
export function trimAll(text: string): string {
  return text.replace(/\s/g, '');
}
