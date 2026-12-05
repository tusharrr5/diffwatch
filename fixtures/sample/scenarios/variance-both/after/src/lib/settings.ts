// A type that flows BOTH ways: callers pass Settings in, and get Settings back out
// (like ky's Options through validateAndMerge and extend).
export interface Settings {
  theme?: string | null;
  pageSize: 10 | 20;
}

export function applySettings(settings: Settings): Settings {
  return { ...settings };
}
