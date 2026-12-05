// Contracts whose printed text hides the real call signature:
// a type predicate (prints as `boolean`), a function-type alias, and a const typed by that alias.
export interface NotFound {
  kind: 'not-found';
}

export interface Timeout {
  kind: 'timeout';
}

export interface Retry {
  kind: 'retry';
}

export function isFinalFailure(value: unknown): value is NotFound | Timeout {
  return typeof value === 'object' && value !== null && (value as { kind?: string }).kind !== 'retry';
}

export type RequestHook = (url: string, attempt: number) => void;

export const noopHook: RequestHook = () => {};
