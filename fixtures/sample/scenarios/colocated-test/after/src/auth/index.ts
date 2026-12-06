// Like Hono's src/middleware/basic-auth/index.ts: its own test sits next to it as index.test.ts.

/** True if the user and password match. */
export function basicAuth(user: string, password: string): boolean {
  if (typeof user !== 'string' || typeof password !== 'string') throw new Error('strings only');
  return user === 'admin' && password === 'secret';
}
