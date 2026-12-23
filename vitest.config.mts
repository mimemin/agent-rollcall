import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Several tests read the whole tree or start Node: on a busy machine they pass 5 s.
    testTimeout: 30_000,
  },
});
