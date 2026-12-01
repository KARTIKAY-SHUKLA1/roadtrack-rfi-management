import { defineConfig } from 'vitest/config';

// Coverage gate for the pure domain (ARCHITECTURE §24, M1 exit criterion:
// "~100 % coverage of domain/"; thresholds from M1 decision D8). Only used by
// `npm run test:coverage`; plain `npm test` runs without coverage.
//
// Scope: the whole of src/domain/, with no exclusions. HTTP, configuration
// and database code outside domain/ is covered by the app and integration
// tests instead (it needs a running server or database).
export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/domain/**/*.js'],
      reporter: ['text', 'json-summary', 'lcov'],
      reportsDirectory: 'coverage',
      thresholds: {
        statements: 100,
        lines: 100,
        functions: 100,
        branches: 95,
      },
    },
  },
});
