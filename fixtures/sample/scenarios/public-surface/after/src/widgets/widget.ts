// Not an entry point itself: src/widgets/index.ts imports it, then exports it under a new name.

/** Builds a widget label. */
export function widget(name: string): string | undefined {
  return `[${name}]`;
}
