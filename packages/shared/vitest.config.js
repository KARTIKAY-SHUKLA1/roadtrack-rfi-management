import { defineConfig } from 'vitest/config';

// Coverage gate for the shared domain code used by the API and the web app
// (chainage, intervals, enums, schemas; thresholds from M1 decision D8).
// Only used by `npm run test:coverage`; plain `npm test` runs without
// coverage. Scope: all of src/, with no exclusions.
export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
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
