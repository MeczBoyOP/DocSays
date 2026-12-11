/**
 * Proof for CLAUDE.md invariant 1 at the database level: with no user set, the API's
 * role sees nothing; with a user set, it sees only that user's rows.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeDbRole, closeDb, initDb, toUserId, withUser, type UserDb, type UserId } from '../src/db/index.js';
import { testUrls } from './env.js';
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

  it('makes the API refuse to start on an unsafe role', async () => {
    // A superuser (the owner connection), and an ordinary login role that owns a table
    // or has BYPASSRLS: each must be refused.
    const probe = `docsays_probe_${randomUUID().slice(0, 8)}`;
    const password = randomUUID();
    const urlFor = (user: string, pass: string) => {
      const url = new URL(testUrls().ownerUrl);
      url.username = user;
      url.password = pass;
      return url.toString();
    };
    await owner.query(`CREATE ROLE ${probe} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`);
    await owner.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${probe}`);
    const probeClient = new pg.Client({ connectionString: urlFor(probe, password) });
    await probeClient.connect();
    await probeClient.query(`CREATE TABLE ${probe}_owned (id int)`);
    await probeClient.end();
    const cases: [string, string, string][] = [
      ['superuser', testUrls().ownerUrl, 'superuser'],
      ['table owner', urlFor(probe, password), 'owns 1 table'],
    ];
    await closeAppDb();
    try {
      for (const [label, url, reason] of cases) {
        initDb(url);
        try {
          await expect(assertSafeDbRole(), label).rejects.toThrow(reason);
        } finally {
          await closeDb();
        }
      }
      await owner.query(`DROP TABLE ${probe}_owned`);
      await owner.query(`ALTER ROLE ${probe} BYPASSRLS`);
      initDb(urlFor(probe, password));
      try {
        await expect(assertSafeDbRole()).rejects.toThrow('BYPASSRLS');
      } finally {
        await closeDb();
      }
    } finally {
      openAppDb();
      await owner.query(`DROP TABLE IF EXISTS ${probe}_owned`);
      await owner.query(`REVOKE ALL ON SCHEMA public FROM ${probe}`);
      await owner.query(`DROP ROLE ${probe}`);
    }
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

describe('every table derived from a document, on its own', () => {
  // Each table is checked directly, with no join through documents: a permissive policy
  // on any one of them must fail here even though the documents policy would hide it
  // from queries that join.
  let aliceVersion: string;

  beforeAll(async () => {
    const v = await owner.query(
      `INSERT INTO document_versions (user_id, document_id, version_number, status, file_name, file_type, byte_size, content_sha256)
       VALUES ($1, $2, 1, 'ready', 'alice.pdf', 'pdf', 3, $3) RETURNING id`,
      [alice, aliceDoc, Buffer.alloc(32, 7)],
    );
    aliceVersion = v.rows[0].id;
    await owner.query('INSERT INTO version_files (version_id, user_id, bytes) VALUES ($1, $2, $3)', [
      aliceVersion,
      alice,
      Buffer.from('pdf'),
    ]);
    await owner.query(
      `INSERT INTO chunks (user_id, document_id, version_id, ordinal, kind, source, content, embedding)
       VALUES ($1, $2, $3, 0, 'text', 'file', 'Alice private text', array_fill(0.1, ARRAY[768])::vector)`,
      [alice, aliceDoc, aliceVersion],
    );
    await owner.query("INSERT INTO version_terms (version_id, user_id, document_id, term) VALUES ($1, $2, $3, 'private')", [
      aliceVersion,
      alice,
      aliceDoc,
    ]);
    const chat = await owner.query("INSERT INTO chats (user_id, title) VALUES ($1, 'Alice chat') RETURNING id", [alice]);
    aliceChat = chat.rows[0].id;
    const message = await owner.query(
      `INSERT INTO messages (user_id, chat_id, role, content, status, sentences)
       VALUES ($1, $2, 'assistant', '', 'verified', '[{"text": "Alice private answer", "citations": [1]}]') RETURNING id`,
      [alice, aliceChat],
    );
    aliceMessage = message.rows[0].id;
    await owner.query(
      `INSERT INTO message_citations (message_id, user_id, n, document_id, version_id, document_name, version_number, quote)
       VALUES ($1, $2, 1, $3, $4, 'alice.pdf', 1, 'Alice private text')`,
      [aliceMessage, alice, aliceDoc, aliceVersion],
    );
  });
  let aliceChat: string;
  let aliceMessage: string;

  const tables = () =>
    [
      ['documents', 'id', aliceDoc],
      ['document_versions', 'id', aliceVersion],
      ['version_files', 'version_id', aliceVersion],
      ['chunks', 'version_id', aliceVersion],
      ['version_terms', 'version_id', aliceVersion],
      ['chats', 'id', aliceChat],
      ['messages', 'id', aliceMessage],
      ['message_citations', 'message_id', aliceMessage],
    ] as const;

  it("are invisible and untouchable to another user, and to no user", async () => {
    for (const actor of [bob, null]) {
      const run = <T>(fn: () => Promise<T>) => (actor ? asUser(actor, fn) : fn());
      for (const [table, key, id] of tables()) {
        const label = `${table} as ${actor ? 'bob' : 'no user'}`;
        await run(async () => {
          // No id filter: everything of Alice's that this table would show.
          expect((await app.query(`SELECT * FROM ${table} WHERE user_id = $1`, [alice])).rows, label).toEqual([]);
          expect((await app.query(`SELECT * FROM ${table} WHERE ${key} = $1`, [id])).rows, label).toEqual([]);
          expect((await app.query(`UPDATE ${table} SET user_id = user_id WHERE ${key} = $1`, [id])).rowCount, label).toBe(0);
          expect((await app.query(`DELETE FROM ${table} WHERE ${key} = $1`, [id])).rowCount, label).toBe(0);
        });
      }
    }
    // Everything is still there.
    for (const [table, key, id] of tables()) {
      expect((await owner.query(`SELECT 1 FROM ${table} WHERE ${key} = $1`, [id])).rowCount, table).toBeGreaterThan(0);
    }
  });

  it("cannot be written for another user", async () => {
    await expect(
      asUser(bob, () =>
        app.query(
          `INSERT INTO chunks (user_id, document_id, version_id, ordinal, kind, source, content, embedding)
           VALUES ($1, $2, $3, 9, 'text', 'file', 'planted', array_fill(0.1, ARRAY[768])::vector)`,
          [alice, aliceDoc, aliceVersion],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asUser(bob, () => app.query('INSERT INTO version_files (version_id, user_id, bytes) VALUES ($1, $2, $3)', [aliceVersion, alice, Buffer.from('x')])),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asUser(bob, () => app.query("INSERT INTO messages (user_id, chat_id, role, content) VALUES ($1, $2, 'user', 'planted')", [alice, aliceChat])),
    ).rejects.toMatchObject({ code: '42501' });
    // Bob's own row pointing at Alice's chat or message: the (id, user_id) keys refuse it.
    await expect(
      asUser(bob, () => app.query("INSERT INTO messages (user_id, chat_id, role, content) VALUES ($1, $2, 'user', 'planted')", [bob, aliceChat])),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      asUser(bob, () => app.query('INSERT INTO message_citations (message_id, user_id, n) VALUES ($1, $2, 9)', [aliceMessage, bob])),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('are visible to their owner', async () => {
    await asUser(alice, async () => {
      for (const [table, key, id] of tables()) {
        expect((await app.query(`SELECT 1 FROM ${table} WHERE ${key} = $1`, [id])).rowCount, table).toBe(1);
      }
    });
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
    for (const closed of ['users', 'sessions', 'schema_migrations', 'ingest_jobs']) expect(reachable).not.toContain(closed);
    for (const open of ['document_versions', 'version_files', 'chunks', 'version_terms', 'chats', 'messages', 'message_citations']) {
      expect(reachable).toContain(open);
    }
  });

  it('allows exactly one policy per reachable table, and that policy is the owner check', async () => {
    // Policies are OR-ed together, so an extra permissive one, or a different expression,
    // or a policy for another role, would quietly widen access. Pin all of it.
    const { rows } = await owner.query<{
      table_name: string;
      policy: string;
      cmd: string;
      permissive: boolean;
      roles: string[];
      qual: string | null;
      check: string | null;
    }>(
      `SELECT c.relname AS table_name, p.polname AS policy, p.polcmd::text AS cmd, p.polpermissive AS permissive,
              ARRAY(SELECT rolname FROM pg_roles r WHERE r.oid = ANY (p.polroles) ORDER BY rolname)::text[] AS roles,
              pg_get_expr(p.polqual, p.polrelid) AS qual,
              pg_get_expr(p.polwithcheck, p.polrelid) AS check
         FROM pg_policy p
         JOIN pg_class c ON c.oid = p.polrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND (has_table_privilege('docsays_app', c.oid, 'SELECT')
               OR has_table_privilege('docsays_app', c.oid, 'INSERT')
               OR has_table_privilege('docsays_app', c.oid, 'UPDATE')
               OR has_table_privilege('docsays_app', c.oid, 'DELETE'))
        ORDER BY c.relname`,
    );
    const tables = rows.map((row) => row.table_name);
    expect(new Set(tables).size, 'one policy per table').toBe(tables.length);
    expect(tables).toEqual(
      expect.arrayContaining([
        'documents',
        'document_versions',
        'version_files',
        'chunks',
        'version_terms',
        'chats',
        'messages',
        'message_citations',
      ]),
    );
    const ownerCheck = /^\(user_id = \( SELECT app_user_id\(\) AS app_user_id\)\)$/;
    for (const row of rows) {
      expect({ table: row.table_name, cmd: row.cmd, permissive: row.permissive, roles: row.roles }).toEqual({
        table: row.table_name,
        cmd: '*',
        permissive: true,
        roles: ['docsays_app'],
      });
      expect(row.qual, row.table_name).toMatch(ownerCheck);
      expect(row.check, row.table_name).toMatch(ownerCheck);
    }
  });

  it('grants the API role nothing that row-level security does not cover', async () => {
    // TRUNCATE ignores row-level security; REFERENCES and TRIGGER are not needed either.
    // Views and materialized views would run with their owner's rights.
    const { rows } = await owner.query<{ name: string; kind: string; privilege: string }>(
      `SELECT c.relname AS name, c.relkind::text AS kind, priv AS privilege
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS priv
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND has_table_privilege('docsays_app', c.oid, priv)
          AND (priv IN ('TRUNCATE', 'REFERENCES', 'TRIGGER') OR c.relkind IN ('v', 'm', 'f'))`,
    );
    expect(rows).toEqual([]);
  });

  it('runs every privileged function with a pinned search_path, never callable by PUBLIC', async () => {
    // SECURITY DEFINER functions run as the owner. Each must pin search_path (so a
    // planted object cannot hijack it) and must not be executable by everyone.
    const { rows } = await owner.query<{ name: string; config: string[] | null; public_exec: boolean }>(
      `SELECT p.proname AS name, p.proconfig AS config,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef`,
    );
    const names = rows.map((fn) => fn.name).sort();
    expect(names.filter((name) => name.startsWith('auth_'))).toHaveLength(7);
    expect(names).toEqual(
      expect.arrayContaining(['ingest_claim', 'ingest_complete', 'ingest_enqueue_trigger', 'ingest_extend', 'ingest_hold']),
    );
    for (const fn of rows) {
      expect(fn.public_exec, fn.name).toBe(false);
      expect(fn.config?.some((setting) => setting.startsWith('search_path=')), fn.name).toBe(true);
    }
  });
});
