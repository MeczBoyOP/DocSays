/**
 * Proof for CLAUDE.md invariant 1 at the database level: with no user set, the API's
 * role sees nothing; with a user set, it sees only that user's rows.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeDbRole, toUserId, withUser, type UserDb, type UserId } from '../src/db/index.js';
import { closeAppDb, openAppDb, ownerClient, rawAppClient } from './helpers.js';

let owner: pg.Client;
let app: pg.Client;
let alice: UserId;
let bob: UserId;
let aliceDoc: string;
let bobDoc: string;

async function createUser(): Promise<UserId> {
  const { rows } = await owner.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'not-a-real-hash') RETURNING id",
    [`rls-${randomUUID()}@example.com`],
  );
  return toUserId(rows[0].id);
}

/** Runs statements as the app role inside one transaction that acts for `userId`. */
async function asUser<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  await app.query('BEGIN');
  try {
    await app.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    return await fn();
  } finally {
    await app.query('ROLLBACK');
  }
}

beforeAll(async () => {
  openAppDb();
  owner = await ownerClient();
  app = await rawAppClient();
  alice = await createUser();
  bob = await createUser();
  // The owner here is a superuser, which bypasses RLS: that is how fixtures get in.
  const a = await owner.query("INSERT INTO documents (user_id, name) VALUES ($1, 'alice.pdf') RETURNING id", [alice]);
  const b = await owner.query("INSERT INTO documents (user_id, name) VALUES ($1, 'bob.pdf') RETURNING id", [bob]);
  aliceDoc = a.rows[0].id;
  bobDoc = b.rows[0].id;
});

afterAll(async () => {
  await app.end();
  await owner.end();
  await closeAppDb();
});

describe('the API database role', () => {
  it('is not a superuser, cannot bypass RLS and owns nothing', async () => {
    const { rows } = await app.query(
      `SELECT current_user AS name, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
              (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned
         FROM pg_roles r WHERE r.rolname = current_user`,
    );
    expect(rows[0]).toEqual({
      name: 'docsays_app',
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
      owned: 0,
    });
    await expect(assertSafeDbRole()).resolves.toBeUndefined();
  });

  it('cannot read or write accounts and sessions directly', async () => {
    for (const statement of [
      'SELECT * FROM users',
      'SELECT * FROM sessions',
      "UPDATE users SET email = 'x@example.com'",
      'DELETE FROM sessions',
      'SELECT * FROM schema_migrations',
    ]) {
      await expect(app.query(statement), statement).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('cannot create tables or switch row-level security off', async () => {
    await expect(app.query('CREATE TABLE sneaky (id int)')).rejects.toMatchObject({ code: '42501' });
    await expect(app.query('ALTER TABLE documents DISABLE ROW LEVEL SECURITY')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(app.query('DROP POLICY documents_owner ON documents')).rejects.toMatchObject({ code: '42501' });
    // Temporary tables too: the role would own them.
    await expect(app.query('CREATE TEMP TABLE sneaky_temp (id int)')).rejects.toMatchObject({ code: '42501' });
  });
});

describe('a query without a user', () => {
  it('returns nothing, even though rows exist', async () => {
    const all = await owner.query('SELECT count(*)::int AS n FROM documents');
    expect(all.rows[0].n).toBeGreaterThanOrEqual(2);

    const { rows } = await app.query('SELECT * FROM documents');
    expect(rows).toEqual([]);
  });

  it('cannot find a row by its id', async () => {
    const { rows } = await app.query('SELECT * FROM documents WHERE id = $1', [aliceDoc]);
    expect(rows).toEqual([]);
  });

  it('cannot insert, update or delete', async () => {
    await expect(
      app.query("INSERT INTO documents (user_id, name) VALUES ($1, 'orphan.pdf')", [alice]),
    ).rejects.toMatchObject({ code: '42501' });

    const updated = await app.query("UPDATE documents SET name = 'hacked'");
    expect(updated.rowCount).toBe(0);
    const deleted = await app.query('DELETE FROM documents');
    expect(deleted.rowCount).toBe(0);

    const { rows } = await owner.query('SELECT name FROM documents WHERE id = ANY($1)', [[aliceDoc, bobDoc]]);
    expect(rows.map((row) => row.name).sort()).toEqual(['alice.pdf', 'bob.pdf']);
  });

  it('still returns nothing on a connection that previously acted for a user', async () => {
    // After a transaction-local setting ends, PostgreSQL leaves the variable as an
    // empty string rather than NULL. The policy must treat that as "no user".
    const seen = await asUser(alice, async () => (await app.query('SELECT id FROM documents')).rows);
    expect(seen).toHaveLength(1);

    const setting = await app.query("SELECT current_setting('app.user_id', true) AS value");
    expect(setting.rows[0].value === '' || setting.rows[0].value === null).toBe(true);
    const { rows } = await app.query('SELECT * FROM documents');
    expect(rows).toEqual([]);
  });

  it('fails closed when the user setting is malformed', async () => {
    await expect(
      asUser('not-a-uuid', async () => app.query('SELECT * FROM documents')),
    ).rejects.toMatchObject({ code: '22P02' });
  });
});

describe('a query for one user', () => {
  it('sees only that user\'s rows', async () => {
    const forAlice = await asUser(alice, async () => (await app.query('SELECT id FROM documents')).rows);
    const forBob = await asUser(bob, async () => (await app.query('SELECT id FROM documents')).rows);
    expect(forAlice).toEqual([{ id: aliceDoc }]);
    expect(forBob).toEqual([{ id: bobDoc }]);
  });

  it('cannot read, change or delete another user\'s row, even by exact id', async () => {
    await asUser(bob, async () => {
      expect((await app.query('SELECT * FROM documents WHERE id = $1', [aliceDoc])).rows).toEqual([]);
      expect((await app.query("UPDATE documents SET name = 'mine now' WHERE id = $1", [aliceDoc])).rowCount).toBe(0);
      expect((await app.query('DELETE FROM documents WHERE id = $1', [aliceDoc])).rowCount).toBe(0);
    });
    const { rows } = await owner.query('SELECT name FROM documents WHERE id = $1', [aliceDoc]);
    expect(rows).toEqual([{ name: 'alice.pdf' }]);
  });

  it('cannot create a row for another user or hand a row to another user', async () => {
    await expect(
      asUser(bob, async () => app.query("INSERT INTO documents (user_id, name) VALUES ($1, 'planted.pdf')", [alice])),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      asUser(bob, async () => app.query('UPDATE documents SET user_id = $1 WHERE id = $2', [alice, bobDoc])),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('withUser()', () => {
  it('refuses to run without a valid user id', async () => {
    const never = async () => {
      throw new Error('the callback must not run');
    };
    for (const bad of [undefined, null, '', 'alice', "' OR 1=1 --", 42, {}]) {
      await expect(withUser(bad as unknown as UserId, never)).rejects.toThrow('A valid user id is required');
    }
    expect(() => toUserId('00000000-0000-0000-0000-00000000000g')).toThrow();
  });

  it('scopes every query to the user and commits their writes', async () => {
    const created = await withUser(alice, async (db) => {
      const { rows } = await db.query<{ id: string }>(
        "INSERT INTO documents (user_id, name) VALUES ($1, 'notes.txt') RETURNING id",
        [db.userId],
      );
      return rows[0]!.id;
    });

    const aliceNames = await withUser(alice, async (db) =>
      (await db.query<{ name: string }>('SELECT name FROM documents ORDER BY name')).rows.map((row) => row.name),
    );
    expect(aliceNames).toEqual(['alice.pdf', 'notes.txt']);

    const bobSees = await withUser(bob, async (db) => (await db.query('SELECT 1 FROM documents WHERE id = $1', [created])).rowCount);
    expect(bobSees).toBe(0);

    await withUser(alice, (db) => db.query('DELETE FROM documents WHERE id = $1', [created]));
  });

  it('rolls back everything when the callback throws', async () => {
    await expect(
      withUser(alice, async (db) => {
        await db.query("INSERT INTO documents (user_id, name) VALUES ($1, 'half-done.txt')", [db.userId]);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const { rows } = await owner.query("SELECT 1 FROM documents WHERE name = 'half-done.txt'");
    expect(rows).toEqual([]);
  });

  it('closes the query handle when the transaction ends', async () => {
    let escaped: UserDb | undefined;
    await withUser(alice, async (db) => {
      escaped = db;
    });
    await expect(escaped!.query('SELECT id FROM documents')).rejects.toThrow('handle is closed');
  });

  it('fails instead of reporting success when the transaction was rolled back', async () => {
    // A swallowed statement error aborts the transaction; PostgreSQL then answers
    // COMMIT with ROLLBACK. That must not look like a successful save.
    await expect(
      withUser(alice, async (db) => {
        await db.query("INSERT INTO documents (user_id, name) VALUES ($1, 'lost-write.txt')", [db.userId]);
        await db.query('SELECT 1/0').catch(() => undefined);
        return 'saved';
      }),
    ).rejects.toThrow('rolled back');
    const { rows } = await owner.query("SELECT 1 FROM documents WHERE name = 'lost-write.txt'");
    expect(rows).toEqual([]);
  });

  it('never leaks one user\'s identity into another request on a shared pool', async () => {
    // Far more concurrent calls than pooled connections, alternating users.
    const calls = Array.from({ length: 60 }, (_, index) => {
      const user = index % 2 === 0 ? alice : bob;
      const expected = index % 2 === 0 ? aliceDoc : bobDoc;
      return withUser(user, async (db) => {
        const { rows } = await db.query<{ id: string }>('SELECT id FROM documents');
        return rows.length === 1 && rows[0]!.id === expected;
      });
    });
    expect((await Promise.all(calls)).every(Boolean)).toBe(true);
  });
});

describe('every table', () => {
  it('is either protected by a forced RLS policy or closed to the API role', async () => {
    // Guards future migrations: a new table that forgets RLS fails this test.
    const { rows } = await owner.query<{
      table_name: string;
      rls_enabled: boolean;
      rls_forced: boolean;
      policies: number;
      has_user_id: boolean;
      app_can_access: boolean;
    }>(
      `SELECT c.relname AS table_name,
              c.relrowsecurity AS rls_enabled,
              c.relforcerowsecurity AS rls_forced,
              (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
              EXISTS (SELECT 1 FROM pg_attribute a
                       WHERE a.attrelid = c.oid AND a.attname = 'user_id' AND a.attnotnull AND NOT a.attisdropped) AS has_user_id,
              (has_table_privilege('docsays_app', c.oid, 'SELECT')
                OR has_table_privilege('docsays_app', c.oid, 'INSERT')
                OR has_table_privilege('docsays_app', c.oid, 'UPDATE')
                OR has_table_privilege('docsays_app', c.oid, 'DELETE')) AS app_can_access
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        ORDER BY c.relname`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);

    const unprotected = rows.filter(
      (table) =>
        table.app_can_access && !(table.rls_enabled && table.rls_forced && table.policies > 0 && table.has_user_id),
    );
    expect(unprotected.map((table) => table.table_name)).toEqual([]);

    const reachable = rows.filter((table) => table.app_can_access).map((table) => table.table_name);
    expect(reachable).toContain('documents');
    for (const closed of ['users', 'sessions', 'schema_migrations']) expect(reachable).not.toContain(closed);
  });

  it('exposes account functions to the API role only, with a pinned search_path', async () => {
    const { rows } = await owner.query<{ name: string; definer: boolean; config: string[] | null; public_exec: boolean }>(
      `SELECT p.proname AS name, p.prosecdef AS definer, p.proconfig AS config,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname LIKE 'auth\\_%'`,
    );
    expect(rows.length).toBe(6);
    for (const fn of rows) {
      expect(fn.definer, fn.name).toBe(true);
      expect(fn.public_exec, fn.name).toBe(false);
      expect(fn.config?.some((setting) => setting.startsWith('search_path=')), fn.name).toBe(true);
    }
  });
});
