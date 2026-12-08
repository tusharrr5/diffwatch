// Vitest configuration: which files are tests, the global setup that builds the fixture git repo
// once before any test runs, and where each run leaves its record (test-results/vitest.json).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Builds the fixture git repo once into a temp folder before any test runs.
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 20_000,
    // Never retry: a test that fails once and passes on a retry is a flaky test, and it must show
    // up as a failure, not be hidden (decision #67).
    retry: 0,
    // Every run writes every test's name, status, duration and failure message, so a failure that
    // doesn't reproduce can still be studied afterwards. CI uploads the file when a run fails.
    reporters: ['default', 'json'],
    outputFile: { json: 'test-results/vitest.json' },
  },
});
