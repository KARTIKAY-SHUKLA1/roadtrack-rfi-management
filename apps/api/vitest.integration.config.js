import { defineConfig } from 'vitest/config';

// Integration tests against a real PostgreSQL 17 (`npm run test:integration`).
// globalSetup migrates a template database once per run with the same
// command developers and Docker use (`prisma migrate deploy`); each test file
// then clones it into its own database (test/integration/support/db.js), so
// files are isolated and can run in parallel.
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.js'],
    globalSetup: ['test/integration/support/globalSetup.js'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
