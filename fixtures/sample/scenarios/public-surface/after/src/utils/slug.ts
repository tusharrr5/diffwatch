// Published through the `./utils/*` pattern export, like Hono's `hono/utils/body`.

/** Lowercase, words joined by dashes. */
export function slugify(text: string, separator: string): string {
  return text.trim().toLowerCase().split(/\s+/).join(separator);
}
