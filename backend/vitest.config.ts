import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Vite resolves tsconfig `paths` natively now, so the vite-tsconfig-paths
  // plugin the scaffold shipped is no longer needed.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.spec.ts'],
  },
});
