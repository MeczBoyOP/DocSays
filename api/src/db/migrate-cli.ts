/** `npm run migrate`: apply pending migrations using the owner connection. */
import { loadDotEnv } from '../config.js';
import { runMigrations } from './migrate.js';

loadDotEnv();

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;

if (!ownerUrl || !appUrl) {
  console.error('MIGRATION_DATABASE_URL and DATABASE_URL must both be set.');
  process.exit(1);
}

try {
  const applied = await runMigrations({ ownerUrl, appUrl, log: (message) => console.log(message) });
  console.log(applied.length === 0 ? 'Database is up to date.' : `Applied ${applied.length} migration(s).`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
