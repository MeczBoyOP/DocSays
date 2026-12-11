/**
 * The only door to the database.
 *
 * The connection pool is private to this module. There is deliberately no exported
 * `query()` and no way to borrow a raw client. Code outside this folder can do two things:
 *
 *   withUser(userId, fn)  run user-data queries inside a transaction that carries the
 *                         user's identity (`app.user_id`), which the row-level-security
 *                         policies read. No user id, no query.
 *   authDb.*              the fixed set of account/session operations, each a narrow
 *                         SECURITY DEFINER function in the database.
 *
 * Even if this helper were bypassed, the database itself returns nothing: the API's role
 * owns no tables, cannot bypass RLS, and every policy matches zero rows when
 * `app.user_id` is unset (CLAUDE.md invariant 1).
 */
import pg from 'pg';

const { Pool } = pg;

let pool: pg.Pool | null = null;

function getPool(): pg.Pool {
  if (!pool) throw new Error('Database is not initialised: call initDb() first');
  return pool;
}

export function initDb(databaseUrl: string, onIdleError?: (err: Error) => void): void {
  if (pool) throw new Error('Database is already initialised');
  pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    // No single statement should run longer than this; ingestion batches its work.
    statement_timeout: 30_000,
  });
  // An idle client can fail (server restart). Without a listener that would crash the process.
  pool.on('error', (err) => onIdleError?.(err));
}

export async function closeDb(): Promise<void> {
  const current = pool;
  pool = null;
  if (current) await current.end();
}

export async function pingDb(): Promise<void> {
  await getPool().query('SELECT 1');
}

/**
 * Refuses to run with a database role that would make row-level security meaningless:
 * a superuser, a role with BYPASSRLS, or a role that owns tables (owners can switch RLS
 * off). This catches DATABASE_URL being pointed at the owner by mistake.
 */
export async function assertSafeDbRole(): Promise<void> {
  const { rows } = await getPool().query<{
    rolname: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
    owned_tables: number;
  }>(
    `SELECT r.rolname, r.rolsuper, r.rolbypassrls,
            (SELECT count(*)::int FROM pg_class c
              WHERE c.relowner = r.oid AND c.relkind IN ('r', 'p')) AS owned_tables
       FROM pg_roles r
      WHERE r.rolname = current_user`,
  );
  const role = rows[0];
  if (!role) throw new Error('Could not read the current database role');
  const problems: string[] = [];
  if (role.rolsuper) problems.push('it is a superuser');
  if (role.rolbypassrls) problems.push('it has BYPASSRLS');
  if (role.owned_tables > 0) problems.push(`it owns ${role.owned_tables} table(s)`);
  if (problems.length > 0) {
    throw new Error(
      `Refusing to start: database role "${role.rolname}" is unsafe for row-level security (${problems.join(', ')}). ` +
        'DATABASE_URL must use the docsays_app role, not the owner.',
    );
  }
}

/* ------------------------------------------------------------------ */
/* User-scoped access                                                  */
/* ------------------------------------------------------------------ */

declare const userIdBrand: unique symbol;
/** A user id that has been checked to be a UUID. Obtain one with toUserId(). */
export type UserId = string & { readonly [userIdBrand]: true };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function toUserId(value: unknown): UserId {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error('A valid user id is required to access user data');
  }
  return value.toLowerCase() as UserId;
}

/** A query handle that only exists inside withUser(). */
export interface UserDb {
  readonly userId: UserId;
  query<Row extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    params?: readonly unknown[],
  ): Promise<pg.QueryResult<Row>>;
}

/**
 * Runs `fn` in one transaction that acts for `userId`. The identity is set with
 * set_config(..., is_local => true), so it ends with the transaction and cannot leak
 * to the next request that reuses this pooled connection.
 *
 * Do not hold this open across slow external calls (model requests, streaming): read
 * what you need, return, then call out.
 */
export async function withUser<T>(userId: UserId, fn: (db: UserDb) => Promise<T>): Promise<T> {
  const checked = toUserId(userId);
  const client = await getPool().connect();
  // pg-pool removes its own listener from a checked-out client. Without one, a connection
  // that dies mid-transaction emits an unhandled 'error' and takes the process down.
  // The failing query rejects on its own, so the listener only has to exist.
  let connectionBroken = false;
  const onError = (): void => {
    connectionBroken = true;
  };
  client.on('error', onError);
  // The handle stops working when the transaction ends, so it can never run on this
  // connection after it has gone back to the pool and been given to another request.
  let open = true;
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.user_id', $1, true)", [checked]);
    const db: UserDb = {
      userId: checked,
      query: (text, params) => {
        if (!open) return Promise.reject(new Error('This UserDb handle is closed: its withUser() transaction has ended'));
        return client.query(text, params ? [...params] : undefined);
      },
    };
    const result = await fn(db);
    open = false;
    // In an aborted transaction PostgreSQL answers COMMIT with ROLLBACK, not an error.
    const committed = await client.query('COMMIT');
    if (committed.command !== 'COMMIT') {
      throw new Error('Transaction was rolled back: a statement inside withUser() failed');
    }
    return result;
  } catch (err) {
    open = false;
    try {
      await client.query('ROLLBACK');
    } catch {
      connectionBroken = true;
    }
    throw err;
  } finally {
    client.removeListener('error', onError);
    // A connection whose ROLLBACK failed is in an unknown state: destroy it.
    client.release(connectionBroken);
  }
}

/* ------------------------------------------------------------------ */
/* Accounts and sessions (before a user is known)                      */
/* ------------------------------------------------------------------ */

export interface UserRecord {
  id: UserId;
  email: string;
  passwordHash: string;
}

export interface SessionRecord {
  userId: UserId;
  email: string;
  expiresAt: Date;
}

export const authDb = {
  /** Returns the new user's id, or null when the email is already registered. */
  async createUser(email: string, passwordHash: string): Promise<UserId | null> {
    const { rows } = await getPool().query<{ id: string | null }>('SELECT auth_create_user($1, $2) AS id', [
      email,
      passwordHash,
    ]);
    const id = rows[0]?.id;
    return id ? toUserId(id) : null;
  },

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    const { rows } = await getPool().query<{ id: string; email: string; password_hash: string }>(
      'SELECT id, email, password_hash FROM auth_get_user_by_email($1)',
      [email],
    );
    const row = rows[0];
    return row ? { id: toUserId(row.id), email: row.email, passwordHash: row.password_hash } : null;
  },

  async createSession(userId: UserId, tokenHash: Buffer, ttlSeconds: number): Promise<Date> {
    const { rows } = await getPool().query<{ expires_at: Date }>(
      'SELECT auth_create_session($1, $2, $3) AS expires_at',
      [userId, tokenHash, ttlSeconds],
    );
    const expiresAt = rows[0]?.expires_at;
    if (!expiresAt) throw new Error('Session was not created');
    return expiresAt;
  },

  /** Returns the session only while it is unexpired. */
  async getSession(tokenHash: Buffer): Promise<SessionRecord | null> {
    const { rows } = await getPool().query<{ user_id: string; email: string; expires_at: Date }>(
      'SELECT user_id, email, expires_at FROM auth_get_session($1)',
      [tokenHash],
    );
    const row = rows[0];
    return row ? { userId: toUserId(row.user_id), email: row.email, expiresAt: row.expires_at } : null;
  },

  async deleteSession(tokenHash: Buffer): Promise<boolean> {
    const { rows } = await getPool().query<{ deleted: boolean }>('SELECT auth_delete_session($1) AS deleted', [
      tokenHash,
    ]);
    return rows[0]?.deleted === true;
  },

  async deleteExpiredSessions(): Promise<number> {
    const { rows } = await getPool().query<{ deleted: number }>('SELECT auth_delete_expired_sessions() AS deleted');
    return rows[0]?.deleted ?? 0;
  },
};

/* ------------------------------------------------------------------ */
/* Ingestion queue (ids only, across users)                            */
/* ------------------------------------------------------------------ */

export interface ClaimedJob {
  versionId: string;
  userId: UserId;
  attempts: number;
  /** Fencing token: every queue call and every pipeline write must present it. */
  lease: string;
}

/**
 * The background worker has to find work before it knows whose it is. The queue table is
 * closed to the app role and holds ids only; these narrow SECURITY DEFINER functions are
 * the whole interface. Everything the worker then reads or writes goes through
 * withUser(job.userId).
 */
export const ingestQueue = {
  async claim(leaseSeconds: number): Promise<ClaimedJob | null> {
    const { rows } = await getPool().query<{ version_id: string; user_id: string; attempts: number; lease: string }>(
      'SELECT version_id, user_id, attempts, lease FROM ingest_claim($1)',
      [leaseSeconds],
    );
    const row = rows[0];
    return row
      ? { versionId: row.version_id, userId: toUserId(row.user_id), attempts: row.attempts, lease: row.lease }
      : null;
  },

  /** False when the lease is lost (claimed by another worker, re-queued, or deleted). */
  async extend(job: ClaimedJob, leaseSeconds: number): Promise<boolean> {
    const { rows } = await getPool().query<{ ok: boolean }>('SELECT ingest_extend($1, $2, $3) AS ok', [
      job.versionId,
      job.lease,
      leaseSeconds,
    ]);
    return rows[0]?.ok === true;
  },

  async complete(job: ClaimedJob): Promise<void> {
    await getPool().query('SELECT ingest_complete($1, $2)', [job.versionId, job.lease]);
  },

  async retryLater(job: ClaimedJob, delaySeconds: number): Promise<void> {
    await getPool().query('SELECT ingest_retry_later($1, $2, $3)', [job.versionId, job.lease, delaySeconds]);
  },
};
