/**
 * Deletion suite (CLAUDE.md invariant 5): after a delete, no row or file with that id
 * exists anywhere.
 *
 * "Anywhere" is checked without a list of places to look: the sweep reads the catalogue and
 * searches every column of every table in the schema, of every type that can hold an id or
 * text (uuid, uuid[], text, varchar, json, jsonb, bytea), for each deleted id and for a
 * marker phrase that occurs only in the deleted file. Stored files are bytea rows in the
 * database (version_files), so they are covered by the same sweep; a separate check proves
 * the API code has no other way to write a file.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import type { AnswerEvent } from '@docsays/shared';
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

type User = TestClient & { userId: string };

beforeAll(async () => {
  app = await startApp({}, createLogger('silent'), models);
  owner = await ownerClient();
});

afterAll(async () => {
  await owner.end();
  await app.close();
});

function worker(small = false): IngestWorker {
  return new IngestWorker(
    {
      embedder: models.embedder,
      llm: noLlm,
      parser: inProcessParser,
      logger: createLogger('silent'),
      settings: { fastModel: 'f', visionModel: 'v', visionEnabled: false, visionMaxPages: 0, maxPages: 50 },
      // Small chunks: many embedding batches, so a delete can land between two of them.
      ...(small ? { chunkOptions: { targetChars: 300, maxChars: 450, overlapChars: 60, tableTargetChars: 300 } } : {}),
    },
    { concurrency: 1, logger: createLogger('silent') },
  );
}

async function newUser(): Promise<User & { email: string }> {
  const client = new TestClient(app.baseUrl);
  const { userId, email } = await signUp(client);
  return Object.assign(client, { userId, email });
}

interface Column {
  table: string;
  column: string;
  type: string;
}

let columnsCache: Column[] | undefined;

/** Every column in the public schema that could hold an id or a piece of text. */
async function searchableColumns(): Promise<Column[]> {
  if (columnsCache) return columnsCache;
  const { rows } = await owner.query<{ table: string; column: string; type: string }>(
    `SELECT c.relname AS table, a.attname AS column, format_type(a.atttypid, NULL) AS type
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
        AND format_type(a.atttypid, NULL) IN ('uuid', 'uuid[]', 'text', 'text[]', 'character varying', 'json', 'jsonb', 'bytea')
      ORDER BY 1, 2`,
  );
  columnsCache = rows;
  return rows;
}

/**
 * Where any of these ids or phrases still appear: "table.column" for each hit. Ids are
 * matched as values and inside text, JSON and arrays; phrases inside text, JSON and bytes.
 */
async function findAnywhere(input: { ids: string[]; phrases?: string[] }): Promise<string[]> {
  const ids = input.ids.map((id) => id.toLowerCase());
  const needles = [...ids, ...(input.phrases ?? [])];
  const hits: string[] = [];
  for (const { table, column, type } of await searchableColumns()) {
    const col = `"${column}"`;
    let sql: string;
    let params: unknown[];
    if (type === 'uuid') {
      sql = `SELECT count(*)::int AS n FROM ${table} WHERE ${col} = ANY ($1::uuid[])`;
      params = [ids];
    } else if (type === 'uuid[]') {
      sql = `SELECT count(*)::int AS n FROM ${table} WHERE ${col} && $1::uuid[]`;
      params = [ids];
    } else if (type === 'bytea') {
      sql = `SELECT count(*)::int AS n FROM ${table}
              WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) AS p(x) WHERE position(convert_to(p.x, 'UTF8') IN ${col}) > 0)`;
      params = [needles];
    } else {
      sql = `SELECT count(*)::int AS n FROM ${table}
              WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) AS p(x) WHERE strpos(lower(${col}::text), lower(p.x)) > 0)`;
      params = [needles];
    }
    const { rows } = await owner.query<{ n: number }>(sql, params);
    if (rows[0]!.n > 0) hits.push(`${table}.${column}: ${rows[0]!.n}`);
  }
  return hits;
}

/** Alice's document, as rich as the app can make one: every kind of row it can leave. */
async function richDocument(alice: User) {
  const marker = `marker-${randomUUID()}`;
  const v1 = await alice.upload({ name: 'ledger.md', bytes: `# Ledger\n\nThe opening balance is 4,100 credits. ${marker}-one\n` });
  await worker().drain();
  const documentId = v1.body.document.id as string;
  // v2 replaces v1, v3 is still queued when the document is deleted.
  const v2 = await alice.upload(
    { name: 'ledger.md', bytes: `# Ledger\n\nThe opening balance is 4,250 credits. ${marker}-two\n` },
    { mode: 'new_version', documentId },
  );
  await worker().drain();
  const v3 = await alice.upload(
    { name: 'ledger.md', bytes: `# Ledger\n\nThe opening balance is 4,300 credits. ${marker}-three\n` },
    { mode: 'new_version', documentId },
  );

  // A chat whose answer cites it, asked of this document only.
  const chatId = (await alice.post('/api/chats', {})).body.chat.id as string;
  models.llm.reply = () =>
    JSON.stringify({
      not_found: false,
      sentences: [{ text: 'The opening balance is 4,250 credits.', citations: [{ source: 1, quote: 'The opening balance is 4,250 credits' }] }],
    });
  const asked = await alice.post(`/api/chats/${chatId}/messages`, { question: 'What is the opening balance?', documentIds: [documentId] });
  const done = parseDone(asked.body as string);
  expect(done.status).toBe('verified');

  const versionIds = [v1.body.version.id, v2.body.version.id, v3.body.version.id] as string[];
  const { rows } = await owner.query<{ id: string }>('SELECT id FROM chunks WHERE document_id = $1', [documentId]);
  const chunkIds = rows.map((row) => row.id);
  expect(chunkIds.length).toBeGreaterThan(0);
  return { marker, documentId, versionIds, chunkIds, chatId, answerId: done.id };
}

function parseDone(text: string) {
  for (const block of text.split('\n\n')) {
    const data = block.split('\n').find((line) => line.startsWith('data: '));
    if (!data) continue;
    const event = JSON.parse(data.slice(6)) as AnswerEvent;
    if (event.type === 'done') return event.message;
  }
  throw new Error('no done event');
}

describe('deleting a document (invariant 5)', () => {
  it('leaves no row anywhere that holds its id, a version id, a chunk id or its text', async () => {
    const alice = await newUser();
    const doc = await richDocument(alice);
    const everything = { ids: [doc.documentId, ...doc.versionIds, ...doc.chunkIds], phrases: [doc.marker] };

    // The sweep does find all of it before the delete, so an empty result afterwards means something.
    const before = await findAnywhere(everything);
    for (const place of ['documents.id', 'document_versions.id', 'version_files.bytes', 'chunks.id', 'chunks.content', 'ingest_jobs.version_id', 'message_citations.document_id', 'messages.document_ids']) {
      expect(before.some((hit) => hit.startsWith(`${place}:`)), place).toBe(true);
    }

    expect((await alice.delete(`/api/documents/${doc.documentId}`)).status).toBe(204);
    expect(await findAnywhere(everything)).toEqual([]);

    // The chat survives, with the cited sentence redacted and the scope emptied.
    const chat = await alice.get(`/api/chats/${doc.chatId}`);
    expect(chat.status).toBe(200);
    const [question, answer] = chat.body.messages;
    expect(question.documentIds).toEqual([]);
    expect(answer.sentences).toEqual([{ text: null, citations: [1] }]);
    expect(answer.citations[0]).toMatchObject({ documentId: null, versionId: null, quote: null, redacted: true });
    // Its words were in the answer; they are gone from it.
    expect(JSON.stringify(chat.body)).not.toContain('4,250');
  });

  it('leaves the same user’s other documents, and other users, untouched', async () => {
    const alice = await newUser();
    const bob = await newUser();
    const gone = await richDocument(alice);
    const kept = await alice.upload({ name: 'kept.md', bytes: `# Kept\n\nThe closing balance is 900 credits. ${randomUUID()}\n` });
    const bobs = await bob.upload({ name: 'ledger.md', bytes: `# Ledger\n\nBob's balance is 12 credits. ${gone.marker}-bob\n` });
    await worker().drain();
    const keptIds = { ids: [kept.body.document.id, kept.body.version.id, bobs.body.document.id, bobs.body.version.id] };
    const keptBefore = await findAnywhere(keptIds);

    expect((await alice.delete(`/api/documents/${gone.documentId}`)).status).toBe(204);
    expect(await findAnywhere({ ids: [gone.documentId, ...gone.versionIds, ...gone.chunkIds] })).toEqual([]);
    expect(await findAnywhere(keptIds)).toEqual(keptBefore);
    // Bob's copy of the marker phrase (his own text) is his, and still there.
    expect(await findAnywhere({ ids: [], phrases: [`${gone.marker}-bob`] })).toEqual(
      expect.arrayContaining([expect.stringMatching(/^chunks\.content:/), expect.stringMatching(/^version_files\.bytes:/)]),
    );
  });

  it('is complete even when the document is deleted while a version is being processed', async () => {
    const alice = await newUser();
    const marker = `marker-${randomUUID()}`;
    const long = Array.from({ length: 300 }, (_, i) => `Paragraph ${i} of the ${marker} report.`).join('\n\n');
    const upload = await alice.upload({ name: 'long.md', bytes: `# Long\n\n${long}\n` });
    const documentId = upload.body.document.id as string;
    const start = models.embedder.calls;
    let deletedMidway = 0;
    models.embedder.beforeBatch = async () => {
      if (models.embedder.calls === start + 2) deletedMidway = (await alice.delete(`/api/documents/${documentId}`)).status;
    };
    try {
      await worker(true).drain();
    } finally {
      models.embedder.beforeBatch = null;
    }
    expect(deletedMidway).toBe(204);
    expect(models.embedder.calls - start).toBe(2);
    expect(await findAnywhere({ ids: [documentId, upload.body.version.id], phrases: [marker] })).toEqual([]);
  });
});

describe('deleting a chat', () => {
  it('leaves no row with its id, its messages’ ids or its question', async () => {
    const alice = await newUser();
    const doc = await richDocument(alice);
    const question = `What does entry ${randomUUID()} say?`;
    models.llm.reply = () => JSON.stringify({ not_found: true, sentences: [] });
    await alice.post(`/api/chats/${doc.chatId}/messages`, { question });
    const { rows } = await owner.query<{ id: string }>('SELECT id FROM messages WHERE chat_id = $1', [doc.chatId]);
    expect(rows.length).toBeGreaterThanOrEqual(4);

    expect((await alice.delete(`/api/chats/${doc.chatId}`)).status).toBe(204);
    expect(await findAnywhere({ ids: [doc.chatId, ...rows.map((r) => r.id)], phrases: [question] })).toEqual([]);
    // The document itself is not touched by deleting a chat about it.
    expect((await alice.get(`/api/documents/${doc.documentId}`)).status).toBe(200);
  });
});

describe('deleting an account', () => {
  it('leaves no row with the user’s id, email, or any id or text of theirs', async () => {
    const alice = await newUser();
    const doc = await richDocument(alice);
    const everything = {
      ids: [alice.userId, doc.documentId, ...doc.versionIds, ...doc.chunkIds, doc.chatId, doc.answerId],
      phrases: [doc.marker, alice.email],
    };
    expect((await findAnywhere(everything)).length).toBeGreaterThan(8);

    expect((await alice.post('/api/auth/delete-account', { password: VALID_PASSWORD })).status).toBe(204);
    expect(await findAnywhere(everything)).toEqual([]);
  });
});

describe('stored files', () => {
  it('live only in the database: the API has no code that writes to disk', () => {
    // Uploads are held in memory (multer memoryStorage) and stored as bytea in
    // version_files, which the sweeps above search. A disk write anywhere in the API would
    // be a place deletion does not reach; this fails if one is added.
    const writers = /\b(writeFile|writeFileSync|createWriteStream|appendFile|appendFileSync|mkdtemp|mkdtempSync|copyFile|rename|diskStorage)\b/;
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts') && writers.test(readFileSync(path, 'utf8'))) offenders.push(path);
      }
    };
    walk(join(import.meta.dirname, '..', 'src'));
    expect(offenders).toEqual([]);
    expect(readFileSync(join(import.meta.dirname, '..', 'src', 'documents', 'routes.ts'), 'utf8')).toContain('memoryStorage');
  });
});
