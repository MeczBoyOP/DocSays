/**
 * Deleting an account removes everything (CLAUDE.md invariant 5): afterwards no row in any
 * table carries the user's id, and the session no longer works. Another user's data is
 * untouched.
 */
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { noLlm } from '../src/ai/llm.js';
import { inProcessParser } from '../src/ingest/parser.js';
import { IngestWorker } from '../src/ingest/worker.js';
import { createLogger } from '../src/logger.js';
import { fakeModels } from './fixtures/models.js';
import { ownerClient, signUp, startApp, TestClient, VALID_PASSWORD, type RunningApp } from './helpers.js';

let app: RunningApp;
let owner: pg.Client;
const models = fakeModels();

beforeAll(async () => {
  app = await startApp({}, createLogger('silent'), models);
  owner = await ownerClient();
});

afterAll(async () => {
  await owner.end();
  await app.close();
});

/** Every row in any public table whose user_id is this user, as "table: count". */
async function rowsOwnedBy(userId: string): Promise<string[]> {
  const { rows: tables } = await owner.query<{ table_name: string }>(
    `SELECT c.relname AS table_name FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'user_id' AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
  );
  const found: string[] = [];
  for (const { table_name } of tables) {
    const { rows } = await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table_name} WHERE user_id = $1`, [userId]);
    if (rows[0]!.n > 0) found.push(`${table_name}: ${rows[0]!.n}`);
  }
  const user = await owner.query('SELECT 1 FROM users WHERE id = $1', [userId]);
  if (user.rowCount) found.push('users: 1');
  return found;
}

async function userWithData() {
  const client = new TestClient(app.baseUrl);
  const { userId, email } = await signUp(client);
  await owner.query('DELETE FROM ingest_jobs');
  const upload = await client.upload({ name: 'handbook.md', bytes: '# Handbook\n\nEvery employee receives 25 days of paid holiday per year.\n' });
  expect(upload.status).toBe(202);
  await new IngestWorker(
    {
      embedder: models.embedder,
      llm: noLlm,
      parser: inProcessParser,
      logger: createLogger('silent'),
      settings: { fastModel: 'f', visionModel: 'v', visionEnabled: false, visionMaxPages: 0, maxPages: 50 },
    },
    { concurrency: 1, logger: createLogger('silent') },
  ).drain();
  // The chat the document was uploaded into.
  const chatId = await client.chat();
  models.llm.reply = () =>
    JSON.stringify({ sentences: [{ text: 'Employees get 25 days.', citations: [{ source: 1, quote: 'receives 25 days of paid holiday' }] }] });
  const asked = await client.post(`/api/chats/${chatId}/messages`, { question: 'How many days of paid holiday do employees get?' });
  expect(asked.body).toContain('"status":"verified"');
  return { client, userId, email, documentId: upload.body.document.id as string, versionId: upload.body.version.id as string };
}

describe('delete account', () => {
  it('asks for the password and changes nothing when it is wrong', async () => {
    const alice = await userWithData();
    const before = await rowsOwnedBy(alice.userId);
    const wrong = await alice.client.post('/api/auth/delete-account', { password: 'not-my-password' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    const missing = await alice.client.post('/api/auth/delete-account', {});
    expect(missing.status).toBe(400);
    expect(await rowsOwnedBy(alice.userId)).toEqual(before);
    expect((await alice.client.get('/api/auth/me')).status).toBe(200);
  });

  it('removes every row of the user, ends the session, and leaves other users alone', async () => {
    const alice = await userWithData();
    const bob = await userWithData();
    expect((await rowsOwnedBy(alice.userId)).length).toBeGreaterThan(5);
    const bobBefore = await rowsOwnedBy(bob.userId);
    const replay = new TestClient(app.baseUrl);
    for (const [name, value] of alice.client.cookies) replay.cookies.set(name, value);

    const response = await alice.client.post('/api/auth/delete-account', { password: VALID_PASSWORD });
    expect(response.status).toBe(204);
    expect(response.setCookies.some((cookie) => /Expires=Thu, 01 Jan 1970/i.test(cookie))).toBe(true);

    expect(await rowsOwnedBy(alice.userId)).toEqual([]);
    for (const [table, key, id] of [
      ['documents', 'id', alice.documentId],
      ['document_versions', 'id', alice.versionId],
      ['version_files', 'version_id', alice.versionId],
      ['chunks', 'version_id', alice.versionId],
      ['ingest_jobs', 'version_id', alice.versionId],
      ['sessions', 'user_id', alice.userId],
    ] as const) {
      expect((await owner.query(`SELECT 1 FROM ${table} WHERE ${key} = $1`, [id])).rowCount, table).toBe(0);
    }

    // The old cookie is dead even if the browser kept it, and the account cannot log in.
    expect(replay.cookies.size).toBe(1);
    expect((await replay.get('/api/auth/me')).status).toBe(401);
    const login = await new TestClient(app.baseUrl).post('/api/auth/login', { email: alice.email, password: VALID_PASSWORD });
    expect(login.status).toBe(401);
    // The email can be used again.
    expect((await new TestClient(app.baseUrl).post('/api/auth/signup', { email: alice.email, password: VALID_PASSWORD })).status).toBe(201);

    expect(await rowsOwnedBy(bob.userId)).toEqual(bobBefore);
    expect((await bob.client.get('/api/auth/me')).status).toBe(200);
  });

  it('cannot be used without a session', async () => {
    const response = await new TestClient(app.baseUrl).post('/api/auth/delete-account', { password: VALID_PASSWORD });
    expect(response.status).toBe(401);
  });
});
