import { defineConfig } from 'vitest/config';

// Database-free unit tests only (parsing, chunking, detection). No global setup, so this can
// run while another test run owns the shared test database: `npx vitest run -c vitest.unit.config.ts`.
export default defineConfig({
  test: {
    include: ['test/ingest.test.ts'],
    testTimeout: 30_000,
  },
});
