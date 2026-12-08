// Worker-thread entry point: runs one analysis inside the limits set by src/isolated.ts.
// Takes: AnalyzeOptions as workerData. Posts back: { report } or { error } (the error's message).
// Kept tiny: everything that can be tested without a thread lives in analyze.ts and isolated.ts.
import { parentPort, workerData } from 'node:worker_threads';
import { analyze, type AnalyzeOptions } from './analyze.js';

try {
  parentPort?.postMessage({ report: analyze(workerData as AnalyzeOptions) });
} catch (error) {
  parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
