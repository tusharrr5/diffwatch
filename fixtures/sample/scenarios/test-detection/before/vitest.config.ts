// Read by DiffWatch as plain text, never run. `checks/**/*.check.ts` is a custom test
// pattern that no default rule would recognize.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'checks/**/*.check.ts'],
  },
});
