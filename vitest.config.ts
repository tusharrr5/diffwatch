// Vitest configuration: which files are tests, and the global setup that builds the
// fixture git repo once before any test runs.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Builds the fixture git repo once into a temp folder before any test runs.
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 20_000,
  },
});
