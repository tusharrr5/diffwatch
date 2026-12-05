// Variance: the same kind of change is safe or breaking depending on which way data flows.
// RequestOptions is an INPUT (a parameter of request). ResponseInfo is an OUTPUT (request
// returns it, and ResponseHook receives it: a parameter of a parameter flips back to output).
export interface RequestOptions {
  retries?: number;
  throwOnError?: boolean | ((status: number) => boolean);
}

export interface ResponseInfo {
  status: number;
  url: string;
}

export type ResponseHook = (info: ResponseInfo) => void;

export function request(url: string, options?: RequestOptions, onResponse?: ResponseHook): ResponseInfo {
  const info: ResponseInfo = { status: url.length > 0 && options?.retries !== -1 ? 200 : 404, url };
  onResponse?.(info);
  return info;
}

export function statusText(code: 200 | 404): 'OK' | 'Not Found' {
  return code === 200 ? 'OK' : 'Not Found';
}
