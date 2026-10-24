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

    // Removes the Kafka topics each test app created.
    globalSetup: ['./test/kafka-global-setup.ts'],
  },
});
