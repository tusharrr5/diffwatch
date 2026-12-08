// Runs once before all tests: builds DiffWatch (dist/) and the fixture git repo into a fresh
// temp folder, and hands the repo's path to every test file through vitest's provide/inject.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    fixtureRepo: string;
  }
}

export const BUILD_SCRIPT = resolve(import.meta.dirname, '../fixtures/build-fixture.sh');

export default function setup(project: TestProject): () => void {
  // The worker-thread and CLI tests run the built JS (a worker can't load .ts on Node 20), so
  // build first. tsc only reads src/ and writes dist/.
  execFileSync('pnpm', ['-s', 'build'], { cwd: resolve(import.meta.dirname, '..'), stdio: 'pipe' });
  const dir = mkdtempSync(join(tmpdir(), 'diffwatch-fixture-'));
  execFileSync(BUILD_SCRIPT, [dir], { stdio: 'pipe' });
  project.provide('fixtureRepo', dir);

  // Teardown: remove the temp repo so test runs don't pile up folders.
  return () => rmSync(dir, { recursive: true, force: true });
}
