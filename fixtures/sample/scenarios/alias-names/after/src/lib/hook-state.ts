import type { Req } from './request-types';

export type HookState = {
  request: Req;
  retryCount: number;
  attempt: number;
};
