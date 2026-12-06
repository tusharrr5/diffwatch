// A generic alias with a default, like ky's KyRequest. Printed expanded, it hides its name.
export type Req<T = unknown> = {
  json: <J = T>() => Promise<J>;
} & { url: string };
