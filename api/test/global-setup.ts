import pg from 'pg';
import { runMigrations } from '../src/db/migrate.js';
import { TEST_DATABASE, testUrls } from './env.js';

/** Rebuilds the test database from scratch, so every run also tests the migrations. */
export async function setup(): Promise<void> {
  const { adminUrl, ownerUrl, appUrl } = testUrls();
  if (!/^[a-z_][a-z0-9_]*$/.test(TEST_DATABASE)) throw new Error(`Unsafe test database name: ${TEST_DATABASE}`);

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
  } finally {
    await admin.end();
  }
  await runMigrations({ ownerUrl, appUrl });
}
