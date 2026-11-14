import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Vite resolves tsconfig `paths` natively now, so the vite-tsconfig-paths
  // plugin the scaffold shipped is no longer needed.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.spec.ts'],
    // Every source file, so code no test loads shows up as 0% instead of vanishing.
    coverage: {
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts'],
      reportsDirectory: './coverage/unit',
      reporter: ['text-summary', 'json', 'html'],
    },
  },
});
