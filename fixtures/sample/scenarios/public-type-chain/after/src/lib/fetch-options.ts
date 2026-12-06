// Request options, shaped like ky's: the barrel re-exports only FetchOptions.
// Method and HttpMethod are not re-exported, but users meet them through FetchOptions.method.

/** HTTP methods the client can send. */
export type Method = 'get' | 'post' | 'query';

/** Older name, kept so existing code still compiles. */
export type HttpMethod = Method;

/** Options for one request. Public: src/lib/index.ts re-exports it. */
export interface FetchOptions {
  url: string;
  method?: HttpMethod;
}

/** What the client keeps after filling in defaults. Internal: nothing re-exports it. */
export interface ResolvedFetchOptions {
  url: string;
  method: HttpMethod;
}
