/**
 * Minimal forward-only migration runner.
 *
 * Connects as the OWNER role (never the app role), makes sure the application role
 * exists, then applies `migrations/*.sql` in filename order, each in its own
 * transaction. Applied files are recorded with a checksum; editing an applied
 * migration is an error. An advisory lock makes concurrent starts safe.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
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

/**
 * A SCRAM-SHA-256 verifier for `password` (RFC 5802/7677, the format pg_authid stores).
 * Sending this instead of the password keeps the plain password out of statement text
 * and therefore out of any server log.
 */
export function scramVerifier(password: string, iterations = 4096): string {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

async function runFormatted(client: pg.Client, template: string, args: string[]): Promise<void> {
  // Utility statements take no bind parameters, so the server builds the statement
  // with format(%I, %L), which quotes identifiers and literals safely.
  const placeholders = args.map((_, i) => `$${i + 1}::text`).join(', ');
  const built = await client.query<{ sql: string }>(`SELECT format('${template}', ${placeholders}) AS sql`, args);
  const statement = built.rows[0]?.sql;
  if (!statement) throw new Error('Could not build a role statement');
  await client.query(statement);
}

async function ensureAppRole(client: pg.Client, password: string, log: (m: string) => void): Promise<void> {
  const existing = await client.query<{
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolreplication: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
    rolinherit: boolean;
    rolcanlogin: boolean;
  }>(
    `SELECT rolsuper, rolbypassrls, rolreplication, rolcreaterole, rolcreatedb, rolinherit, rolcanlogin
       FROM pg_roles WHERE rolname = $1`,
    [APP_ROLE],
  );
  const role = existing.rows[0];
  if (!role) {
    await runFormatted(
      client,
      'CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',
      [APP_ROLE, scramVerifier(password)],
    );
    log(`created database role ${APP_ROLE}`);
  } else {
    // Naming SUPERUSER, BYPASSRLS or REPLICATION in ALTER ROLE needs those privileges
    // even to switch them off, which a managed database's owner does not have. So an
    // existing role is checked, not re-asserted, and only its password is updated.
    const unsafe = (
      [
        ['SUPERUSER', role.rolsuper],
        ['BYPASSRLS', role.rolbypassrls],
        ['REPLICATION', role.rolreplication],
        ['CREATEROLE', role.rolcreaterole],
        ['CREATEDB', role.rolcreatedb],
        ['INHERIT', role.rolinherit],
      ] as const
    )
      .filter(([, on]) => on)
      .map(([name]) => name);
    if (unsafe.length > 0 || !role.rolcanlogin) {
      throw new Error(
        `Role ${APP_ROLE} exists but is unsafe (${[...unsafe, ...(role.rolcanlogin ? [] : ['NOLOGIN'])].join(', ')}). ` +
          'Drop it or fix it as a superuser, then start again.',
      );
    }
    await runFormatted(client, 'ALTER ROLE %I WITH PASSWORD %L', [APP_ROLE, scramVerifier(password)]);
  }

  const db = await client.query<{ name: string }>('SELECT current_database() AS name');
  const dbName = db.rows[0]!.name;
  await runFormatted(client, 'GRANT CONNECT ON DATABASE %I TO %I', [dbName, APP_ROLE]);
  // PUBLIC may create temporary tables by default; the app role would own those.
  await runFormatted(client, 'REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', [dbName]);
  await runFormatted(client, 'REVOKE TEMPORARY ON DATABASE %I FROM %I', [dbName, APP_ROLE]);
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
