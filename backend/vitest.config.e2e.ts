import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],

    // The end-to-end suite talks to one real database. Running files in
    // parallel would let them interfere with each other's state.
    fileParallelism: false,

    // Throwaway Postgres, Redis, Kafka and Mailpit, started once per run.
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup-env.ts'],

    coverage: {
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts'],
      reportsDirectory: './coverage/e2e',
      reporter: ['text-summary', 'json', 'html'],
    },
  },
});
