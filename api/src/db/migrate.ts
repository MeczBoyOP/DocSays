/**
 * Minimal forward-only migration runner.
 *
 * Connects as the OWNER role (never the app role), makes sure the application role
 * exists, then applies `migrations/*.sql` in filename order, each in its own
 * transaction. Applied files are recorded with a checksum; editing an applied
 * migration is an error. An advisory lock makes concurrent starts safe.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/** The role the API connects as. Migrations grant privileges to this exact name. */
export const APP_ROLE = 'docsays_app';

const ADVISORY_LOCK_KEY = 4_815_162_342;

export interface MigrateOptions {
  /** Owner connection string. */
  ownerUrl: string;
  /** App connection string; its user must be docsays_app and its password is set on the role. */
  appUrl: string;
  migrationsDir?: string;
  log?: (message: string) => void;
}

export function defaultMigrationsDir(): string {
  // api/src/db/migrate.ts (dev, tests) and api/dist/*.js (bundle) both resolve to api/migrations.
  const candidates = ['../../migrations', '../migrations'].map((relative) =>
    fileURLToPath(new URL(relative, import.meta.url)),
  );
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`Migrations folder not found (looked in ${candidates.join(', ')})`);
  return found;
}

function appCredentials(appUrl: string): { user: string; password: string } {
  const url = new URL(appUrl);
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  if (user !== APP_ROLE) {
    throw new Error(`DATABASE_URL must connect as "${APP_ROLE}" (got "${user}")`);
  }
  if (!password) throw new Error('DATABASE_URL must include a password for the app role');
  return { user, password };
}

async function ensureAppRole(client: pg.Client, password: string, log: (m: string) => void): Promise<void> {
  const attributes = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS';
  const existing = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE]);
  // Utility statements take no bind parameters, so the server builds the statement
  // with format(%I, %L), which quotes the identifier and the literal safely.
  const verb = existing.rowCount ? 'ALTER' : 'CREATE';
  const built = await client.query<{ sql: string }>(
    `SELECT format('${verb} ROLE %I WITH ${attributes} PASSWORD %L', $1::text, $2::text) AS sql`,
    [APP_ROLE, password],
  );
  const statement = built.rows[0]?.sql;
  if (!statement) throw new Error('Could not build the role statement');
  await client.query(statement);
  if (!existing.rowCount) log(`created database role ${APP_ROLE}`);

  const db = await client.query<{ name: string }>('SELECT current_database() AS name');
  const grant = await client.query<{ sql: string }>(
    "SELECT format('GRANT CONNECT ON DATABASE %I TO %I', $1::text, $2::text) AS sql",
    [db.rows[0]?.name, APP_ROLE],
  );
  await client.query(grant.rows[0]!.sql);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
  // Since PostgreSQL 15 nobody but the owner may create objects in public; make that
  // explicit so the app role can never create tables (which it would then own).
  await client.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
  await client.query(`REVOKE CREATE ON SCHEMA public FROM ${APP_ROLE}`);
}

/** Applies pending migrations. Returns the names of the files applied in this run. */
export async function runMigrations(options: MigrateOptions): Promise<string[]> {
  const log = options.log ?? (() => undefined);
  const dir = options.migrationsDir ?? defaultMigrationsDir();
  const { password } = appCredentials(options.appUrl);

  const files = (await readdir(dir)).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
  if (files.length === 0) throw new Error(`No migration files found in ${dir}`);

  const client = new pg.Client({ connectionString: options.ownerUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
    await ensureAppRole(client, password, log);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    await client.query(`REVOKE ALL ON schema_migrations FROM PUBLIC`);
    await client.query(`REVOKE ALL ON schema_migrations FROM ${APP_ROLE}`);

    const done = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations');
    const checksums = new Map(done.rows.map((row) => [row.name, row.checksum]));

    for (const file of files) {
      // Normalise line endings so a checkout on Windows and one on Linux agree.
      const sql = (await readFile(join(dir, file), 'utf8')).replace(/\r\n/g, '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = checksums.get(file);
      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new Error(`Migration ${file} was changed after it was applied. Add a new migration instead.`);
        }
        continue;
      }
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [file, checksum]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      applied.push(file);
      log(`applied migration ${file}`);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
  return applied;
}
