// Resource limits for one analysis (audit finding A13, decision #61).
// Takes: nothing; other modules read DEFAULT_LIMITS and merge a caller's overrides. Returns: the limit
// values, and LimitExceeded, the error a snapshot throws when the repo is too big to analyze at all.
import type { LimitHit } from './types.js';

export type Limits = {
  /** Whole analysis, wall clock. Enforced by terminating the worker (src/isolated.ts). */
  timeoutMs: number;
  /** V8 old-generation heap for the worker. Exceeding it terminates the worker. */
  maxMemoryMb: number;
  /** A code file larger than this is not parsed (generated bundles, data tables). */
  maxFileBytes: number;
  /** Code files in one snapshot. Above it, nothing is analyzed. */
  maxFiles: number;
  /** Total size of the code files in one snapshot. Above it, nothing is analyzed. */
  maxSnapshotBytes: number;
};

/**
 * Defaults, from measurements on the largest corpus repos (docs/benchmark.md, "Resource use and limits").
 * - Hand-written files there are at most 194 KB. Every file over 1 MB is generated, and parsing
 *   them made one Effect analysis 4x slower without changing the answer.
 * - Effect (46 MB parsed, base and head) peaks just under 4 GB, the heap cap.
 * - 100 MB and 20,000 files are about twice Effect: a repo that big is refused quickly, before
 *   the heap cap would stop it slowly.
 * - The slowest run measured took 23 s; 10 minutes only stops a runaway.
 */
export const DEFAULT_LIMITS: Limits = {
  timeoutMs: 10 * 60_000,
  maxMemoryMb: 4096,
  maxFileBytes: 1024 * 1024,
  maxFiles: 20_000,
  maxSnapshotBytes: 100 * 1024 * 1024,
};

export function withDefaults(overrides: Partial<Limits> = {}): Limits {
  return { ...DEFAULT_LIMITS, ...overrides };
}

/** Thrown before any parsing when a snapshot breaks a whole-repo limit; analyze.ts turns it into a report. */
export class LimitExceeded extends Error {
  constructor(readonly hit: LimitHit) {
    super(hit.detail);
    this.name = 'LimitExceeded';
  }
}
