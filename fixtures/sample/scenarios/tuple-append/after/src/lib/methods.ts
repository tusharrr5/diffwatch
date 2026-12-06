// A const tuple of supported methods, like ky's `requestMethods`: other code only reads it.

/** Every method the client supports, in the order they are set up. */
export const methods = ['get', 'post', 'query'] as const;

/** Sets up one handler per supported method. */
export function setupHandlers(register: (method: string) => void): void {
  for (const method of methods) register(method);
}
