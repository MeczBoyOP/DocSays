import { loadDotEnv } from '../src/config.js';

export const TEST_DATABASE = process.env.TEST_DATABASE_NAME ?? 'docsays_test';

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

/**
 * Tests run against a real PostgreSQL, in their own database on the same server the
 * .env points at. The database is dropped and rebuilt from migrations on every run.
 */
export function testUrls(): { adminUrl: string; ownerUrl: string; appUrl: string } {
  loadDotEnv();
  const owner = process.env.MIGRATION_DATABASE_URL;
  const app = process.env.DATABASE_URL;
  if (!owner || !app) {
    throw new Error('Tests need MIGRATION_DATABASE_URL and DATABASE_URL (see .env.example).');
  }
  return {
    adminUrl: withDatabase(owner, 'postgres'),
    ownerUrl: withDatabase(owner, TEST_DATABASE),
    appUrl: withDatabase(app, TEST_DATABASE),
  };
}
