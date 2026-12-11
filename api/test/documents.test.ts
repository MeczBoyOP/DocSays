/**
 * Upload and ingestion against real Postgres: statuses, rejections, duplicates, versions
 * (CLAUDE.md invariant 4), deletion (invariant 5) and isolation (invariant 1).
 * The embedder is a deterministic fake and no language model is configured.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noLlm, type Llm } from '../src/ai/llm.js';
import { ingestQueue, toUserId, withUser } from '../src/db/index.js';
import { inProcessParser } from '../src/ingest/parser.js';
import { processVersion, type PipelineDeps } from '../src/ingest/pipeline.js';
import { IngestWorker } from '../src/ingest/worker.js';
import { createLogger } from '../src/logger.js';
import { buildDocx } from './fixtures/docx.js';
import { FakeEmbedder } from './fixtures/embedder.js';
import { buildPdf, lineTexts, tableTexts } from './fixtures/pdf.js';
import { ownerClient, signUp, startApp, TestClient, type RunningApp } from './helpers.js';

let app: RunningApp;
let owner: pg.Client;
let embedder: FakeEmbedder;
let worker: IngestWorker;
let deps: Omit<PipelineDeps, 'signal'>;

beforeAll(async () => {
  app = await startApp();
  owner = await ownerClient();
});

afterAll(async () => {
  await owner.end();
  await app.close();
});

beforeEach(async () => {
  // Jobs from other tests must not leak into this one's drain().
  await owner.query('DELETE FROM ingest_jobs');
  embedder = new FakeEmbedder();
  deps = {
    embedder,
    llm: noLlm,
    parser: inProcessParser,
    logger: createLogger('silent'),
    settings: { fastModel: 'f', visionModel: 'v', visionEnabled: false, visionMaxPages: 0, maxPages: 50 },
    chunkOptions: { targetChars: 300, maxChars: 450, overlapChars: 60, tableTargetChars: 300 },
  };
  worker = new IngestWorker(deps, { concurrency: 1, logger: createLogger('silent') });
});

const countRows = async (table: string, versionId: string): Promise<number> =>
  (await owner.query(`SELECT 1 FROM ${table} WHERE version_id = $1`, [versionId])).rowCount ?? 0;

async function newUser(): Promise<TestClient & { userId: string }> {
  const client = new TestClient(app.baseUrl);
  const { userId } = await signUp(client);
  return Object.assign(client, { userId });
}

const text = (words: string) => `# Handbook\n\n${words}\n`;
/** The chunk that text(words) becomes: the heading's text leads the first chunk. */
const chunkOf = (words: string) => `Handbook\n\n${words}`;

/** What retrieval may read: chunks of the document's current version only. */
async function searchableContent(userId: string, documentId: string): Promise<string[]> {
  return withUser(toUserId(userId), async (db) => {
    const { rows } = await db.query<{ content: string }>(
      `SELECT c.content FROM chunks c JOIN documents d ON d.current_version_id = c.version_id
        WHERE d.id = $1 ORDER BY c.ordinal`,
      [documentId],
    );
    return rows.map((row) => row.content);
  });
}

describe('upload', () => {
  it('returns at once with a queued version, then the worker makes it ready', async () => {
    const alice = await newUser();
    const response = await alice.upload({ name: 'policy.md', bytes: text('Holiday allowance is 25 days per year.') });
    expect(response.status).toBe(202);
    expect(response.body.version).toMatchObject({ versionNumber: 1, status: 'queued', fileType: 'md', fileName: 'policy.md' });
    expect(response.body.document).toMatchObject({ name: 'policy.md', current: null, pending: { status: 'queued' } });

    expect(await worker.drain()).toBe(1);
    const list = await alice.get('/api/documents');
    const doc = list.body.documents.find((d: { id: string }) => d.id === response.body.document.id);
    expect(doc.current).toMatchObject({ versionNumber: 1, status: 'ready', error: null });
    expect(doc.current.chunkCount).toBeGreaterThan(0);
    expect(doc.pending).toBeNull();

    const { rows } = await owner.query(
      `SELECT section, kind, tsv IS NOT NULL AS has_tsv, vector_dims(embedding) AS dims FROM chunks WHERE version_id = $1`,
      [response.body.version.id],
    );
    expect(rows[0]).toEqual({ section: 'Handbook', kind: 'text', has_tsv: true, dims: 768 });
  });

  it('indexes PDF tables with their header row and page numbers', async () => {
    const alice = await newUser();
    const rows = Array.from({ length: 30 }, (_, i) => [`Region ${i + 1}`, `${i + 10}.5`, `${i}%`]);
    const pdf = buildPdf([
      {
        texts: [
          { x: 72, y: 740, text: 'Regional results', size: 18 },
          ...lineTexts(['Revenue for each region is listed below.'], { top: 710 }),
          { x: 72, y: 680, text: 'Table 1: Revenue by region' },
          ...tableTexts([['Region', 'Revenue', 'Growth'], ...rows.slice(0, 20)], { top: 660, columns: [72, 250, 400], lineHeight: 15 }),
        ],
      },
      { texts: tableTexts([['Region', 'Revenue', 'Growth'], ...rows.slice(20)], { top: 740, columns: [72, 250, 400], lineHeight: 15 }) },
    ]);
    const response = await alice.upload({ name: 'results.pdf', bytes: pdf });
    expect(response.status).toBe(202);
    expect(response.body.version.pageCount).toBe(2);
    await worker.drain();

    const { rows: chunks } = await owner.query<{ content: string; page_start: number; page_end: number }>(
      `SELECT content, page_start, page_end FROM chunks WHERE version_id = $1 AND kind = 'table' ORDER BY ordinal`,
      [response.body.version.id],
    );
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content).toContain('Table 1: Revenue by region');
      expect(chunk.content).toContain('| Region | Revenue | Growth |');
    }
    expect(chunks[0]!.page_start).toBe(1);
    expect(chunks[chunks.length - 1]!.page_end).toBe(2);
    expect(chunks.map((c) => c.content).join('\n')).toContain('| Region 30 | 39.5 | 29% |');
  });

  it('indexes Word files', async () => {
    const alice = await newUser();
    const docx = buildDocx([{ heading: 'Leave' }, { paragraph: 'Staff get 25 days.' }, { table: [['Grade', 'Days'], ['A', '25']] }]);
    const response = await alice.upload({ name: 'leave.docx', bytes: docx });
    expect(response.status).toBe(202);
    await worker.drain();
    const content = await searchableContent(alice.userId, response.body.document.id);
    expect(content).toEqual(['Leave\n\nStaff get 25 days.', '| Grade | Days |\n| --- | --- |\n| A | 25 |']);
  });

  it('rejects files it cannot read, saying why', async () => {
    const alice = await newUser();
    const cases: [string, Buffer | string, number, string][] = [
      ['photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), 415, 'UNSUPPORTED_FILE'],
      ['renamed.pdf', 'this is not a pdf', 415, 'UNSUPPORTED_FILE'],
      ['locked.pdf', buildPdf([{ texts: [] }], { encrypted: true }), 422, 'UNREADABLE_FILE'],
      ['broken.pdf', '%PDF-1.7 broken broken', 422, 'UNREADABLE_FILE'],
      ['latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9]), 422, 'UNREADABLE_FILE'],
    ];
    for (const [name, bytes, status, code] of cases) {
      const response = await alice.upload({ name, bytes });
      expect([name, response.status, response.body.error.code]).toEqual([name, status, code]);
    }
    const locked = await alice.upload({ name: 'locked.pdf', bytes: buildPdf([{ texts: [] }], { encrypted: true }) });
    expect(locked.body.error.message).toContain('password-protected');
    expect((await alice.get('/api/documents')).body.documents).toEqual([]);
  });

  it('enforces the size and page limits', async () => {
    const limited = await startApp({
      upload: { maxBytes: 1024, maxPages: 2, rateLimit: { max: 100, windowSeconds: 3600 }, concurrentPerUser: 5, concurrentTotal: 5 },
    });
    try {
      const client = new TestClient(limited.baseUrl);
      await signUp(client);
      const big = await client.upload({ name: 'big.txt', bytes: 'x'.repeat(2048) });
      expect([big.status, big.body.error.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
      const long = await client.upload({ name: 'long.pdf', bytes: buildPdf([{ texts: [] }, { texts: [] }, { texts: [] }]) });
      expect(long.status).toBe(422);
      expect(long.body.error.message).toContain('the limit is 2');
    } finally {
      await limited.close();
    }
  });

  it('requires a signed-in user and a file', async () => {
    const anonymous = await new TestClient(app.baseUrl).upload({ name: 'a.txt', bytes: 'hello' });
    expect(anonymous.status).toBe(401);
    const alice = await newUser();
    const empty = await alice.request('POST', '/api/documents', { form: new FormData() });
    expect([empty.status, empty.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('rejects the exact same file twice in one chat, whatever it is called', async () => {
    const alice = await newUser();
    expect((await alice.upload({ name: 'a.md', bytes: text('Same bytes.') })).status).toBe(202);
    const again = await alice.upload({ name: 'b.md', bytes: text('Same bytes.') });
    expect([again.status, again.body.error.code]).toEqual([409, 'DUPLICATE_DOCUMENT']);
    expect(again.body.error.message).toContain('"a.md"');
    // Each chat has its own documents, so the same file may go into a second chat,
    // and the same name there is not a clash either.
    const second = (await alice.post('/api/chats', {})).body.chat.id as string;
    expect((await alice.upload({ name: 'a.md', bytes: text('Same bytes.') }, { chatId: second })).status).toBe(202);
    // Another user may upload the same file: duplicates are per user.
    const bob = await newUser();
    expect((await bob.upload({ name: 'a.md', bytes: text('Same bytes.') })).status).toBe(202);
  });

  it('puts a new document into a chat: one must be named, and it must be the user’s', async () => {
    const alice = await newUser();
    const none = await alice.upload({ name: 'a.md', bytes: text('No chat.') }, { chatId: '' });
    expect([none.status, none.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    const invented = await alice.upload({ name: 'a.md', bytes: text('No such chat.') }, { chatId: randomUUID() });
    expect([invented.status, invented.body.error.code]).toEqual([404, 'NOT_FOUND']);

    const chatId = (await alice.chat())!;
    const uploaded = await alice.upload({ name: 'a.md', bytes: text('In a chat.') });
    expect(uploaded.body.document).toMatchObject({ chatId, chatTitle: 'New chat' });
    // A new version stays in its document's chat, wherever the request says.
    const other = (await alice.post('/api/chats', {})).body.chat.id as string;
    const v2 = await alice.upload(
      { name: 'a.md', bytes: text('In a chat, again.') },
      { mode: 'new_version', documentId: uploaded.body.document.id, chatId: other },
    );
    expect(v2.status).toBe(202);
    expect(v2.body.document.chatId).toBe(chatId);
  });

  it('asks whether a same-name upload is a new version or a separate document', async () => {
    const alice = await newUser();
    const first = await alice.upload({ name: 'Policy.md', bytes: text('Version one.') });
    await worker.drain();
    const clash = await alice.upload({ name: 'policy.md', bytes: text('Version two.') });
    expect(clash.status).toBe(409);
    expect(clash.body.error).toMatchObject({
      code: 'NAME_CONFLICT',
      details: { documentId: first.body.document.id, name: 'Policy.md', currentVersionNumber: 1 },
    });

    const separate = await alice.upload({ name: 'policy.md', bytes: text('Version two.') }, { mode: 'separate' });
    expect(separate.status).toBe(202);
    expect(separate.body.document.id).not.toBe(first.body.document.id);

    const asVersion = await alice.upload(
      { name: 'policy.md', bytes: text('Version three.') },
      { mode: 'new_version', documentId: first.body.document.id },
    );
    expect(asVersion.status).toBe(202);
    expect(asVersion.body.version.versionNumber).toBe(2);
    expect(asVersion.body.document.id).toBe(first.body.document.id);
  });
});

describe('versions (invariant 4)', () => {
  it('keeps answering from the old version until the new one is complete, then switches atomically', async () => {
    const alice = await newUser();
    const v1 = await alice.upload({ name: 'prices.md', bytes: text('The basic plan costs 10 euros.') });
    await worker.drain();
    const docId = v1.body.document.id;
    expect(await searchableContent(alice.userId, docId)).toEqual([chunkOf('The basic plan costs 10 euros.')]);

    // Upload v2 with enough text for several embedding batches, and pause mid-way.
    const longText = Array.from({ length: 400 }, (_, i) => `Line ${i}: the basic plan costs 12 euros.`).join('\n\n');
    const v2 = await alice.upload({ name: 'prices.md', bytes: text(longText) }, { mode: 'new_version', documentId: docId });
    let release!: () => void;
    const paused = new Promise<void>((resolve) => (release = resolve));
    let seenMidway: string[] | null = null;
    let v2ChunksMidway = 0;
    let batches = 0;
    embedder.beforeBatch = async () => {
      batches += 1;
      if (batches === 2) {
        // Some v2 chunks are already written; retrieval must still see only v1.
        seenMidway = await searchableContent(alice.userId, docId);
        v2ChunksMidway = (await owner.query('SELECT 1 FROM chunks WHERE version_id = $1', [v2.body.version.id])).rowCount ?? 0;
        await paused;
      }
    };
    const draining = worker.drain();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const listMidway = (await alice.get('/api/documents')).body.documents[0];
    expect(listMidway.current.versionNumber).toBe(1);
    expect(listMidway.pending).toMatchObject({ versionNumber: 2, status: 'indexing' });
    release();
    await draining;

    expect(v2ChunksMidway).toBeGreaterThan(0);
    expect(seenMidway).toEqual([chunkOf('The basic plan costs 10 euros.')]);

    const after = await searchableContent(alice.userId, docId);
    expect(after.join(' ')).toContain('12 euros');
    expect(after.join(' ')).not.toContain('10 euros');

    // No chunk and no stored file of the old version survives.
    const old = v1.body.version.id;
    expect((await owner.query('SELECT 1 FROM chunks WHERE version_id = $1', [old])).rowCount).toBe(0);
    expect((await owner.query('SELECT 1 FROM version_files WHERE version_id = $1', [old])).rowCount).toBe(0);
    const versions = (await alice.get(`/api/documents/${docId}`)).body.versions;
    expect(versions.map((v: { versionNumber: number; status: string }) => [v.versionNumber, v.status])).toEqual([
      [2, 'ready'],
      [1, 'superseded'],
    ]);
  });

  it('leaves the old version working when the new one fails to process', async () => {
    const alice = await newUser();
    const v1 = await alice.upload({ name: 'manual.pdf', bytes: buildPdf([{ texts: lineTexts(['Press the red button to stop.'], { top: 700 }) }]) });
    await worker.drain();
    const docId = v1.body.document.id;

    // v2 is a scan: no text layer and no vision model, so it cannot be read.
    const v2 = await alice.upload({ name: 'manual.pdf', bytes: buildPdf([{ image: true }]) }, { mode: 'new_version', documentId: docId });
    await worker.drain();

    const doc = (await alice.get(`/api/documents/${docId}`)).body.document;
    expect(doc.current).toMatchObject({ versionNumber: 1, status: 'ready' });
    expect(doc.pending).toMatchObject({ versionNumber: 2, status: 'failed' });
    expect(doc.pending.error).toMatch(/scan/);
    expect(await searchableContent(alice.userId, docId)).toEqual(['Press the red button to stop.']);
    expect((await owner.query('SELECT 1 FROM chunks WHERE version_id = $1', [v2.body.version.id])).rowCount).toBe(0);
  });

  it('retries transient failures, then fails with a reason, and old content stays', async () => {
    const alice = await newUser();
    const v1 = await alice.upload({ name: 'faq.md', bytes: text('Opening hours are 9 to 5.') });
    await worker.drain();
    const docId = v1.body.document.id;
    const v2 = await alice.upload({ name: 'faq.md', bytes: text('Opening hours are 8 to 6.') }, { mode: 'new_version', documentId: docId });
    embedder.beforeBatch = async () => {
      throw new Error('model crashed');
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await owner.query('UPDATE ingest_jobs SET run_after = now() WHERE version_id = $1', [v2.body.version.id]);
      expect(await worker.runOnce()).toBe(true);
    }
    const doc = (await alice.get(`/api/documents/${docId}`)).body.document;
    expect(doc.pending).toMatchObject({ status: 'failed', error: expect.stringContaining('Try again') });
    expect(await searchableContent(alice.userId, docId)).toEqual([chunkOf('Opening hours are 9 to 5.')]);

    // Retry works once the problem is gone.
    embedder.beforeBatch = null;
    const retry = await alice.post(`/api/documents/${docId}/versions/${v2.body.version.id}/retry`);
    expect(retry.status).toBe(202);
    await worker.drain();
    expect(await searchableContent(alice.userId, docId)).toEqual([chunkOf('Opening hours are 8 to 6.')]);
    const again = await alice.post(`/api/documents/${docId}/versions/${v2.body.version.id}/retry`);
    expect([again.status, again.body.error.code]).toEqual([409, 'CONFLICT']);
  });

  it('never lets an older version replace a newer one that finished first', async () => {
    const alice = await newUser();
    const v1 = await alice.upload({ name: 'race.md', bytes: text('First.') });
    const docId = v1.body.document.id;
    const v2 = await alice.upload({ name: 'race.md', bytes: text('Second.') }, { mode: 'new_version', documentId: docId });
    // Process v2 before v1.
    await owner.query("UPDATE ingest_jobs SET run_after = now() + interval '1 hour' WHERE version_id = $1", [v1.body.version.id]);
    await worker.drain();
    await owner.query('UPDATE ingest_jobs SET run_after = now() WHERE version_id = $1', [v1.body.version.id]);
    await worker.drain();
    const versions = (await alice.get(`/api/documents/${docId}`)).body.versions;
    expect(versions.map((v: { versionNumber: number; status: string }) => [v.versionNumber, v.status])).toEqual([
      [2, 'ready'],
      [1, 'superseded'],
    ]);
    expect(await searchableContent(alice.userId, docId)).toEqual([chunkOf('Second.')]);
    expect(v2.status).toBe(202);
    // The older version left nothing behind: no chunks, no stored file.
    expect(await countRows('chunks', v1.body.version.id)).toBe(0);
    expect(await countRows('version_files', v1.body.version.id)).toBe(0);
  });

  it('retires an older version that fails after a newer one became current, and refuses to retry it', async () => {
    const alice = await newUser();
    const v1 = await alice.upload({ name: 'plan.pdf', bytes: buildPdf([{ texts: lineTexts(['Plan one.'], { top: 700 }) }]) });
    await worker.drain();
    const docId = v1.body.document.id;
    // v2 cannot be read (a scan, no vision model); v3 can. v3 finishes first.
    const v2 = await alice.upload({ name: 'plan.pdf', bytes: buildPdf([{ image: true }]) }, { mode: 'new_version', documentId: docId });
    const v3 = await alice.upload(
      { name: 'plan.pdf', bytes: buildPdf([{ texts: lineTexts(['Plan three.'], { top: 700 }) }]) },
      { mode: 'new_version', documentId: docId },
    );
    await owner.query("UPDATE ingest_jobs SET run_after = now() + interval '1 hour' WHERE version_id = $1", [v2.body.version.id]);
    await worker.drain();
    await owner.query('UPDATE ingest_jobs SET run_after = now() WHERE version_id = $1', [v2.body.version.id]);
    await worker.drain();

    const versions = (await alice.get(`/api/documents/${docId}`)).body.versions;
    expect(versions.map((v: { versionNumber: number; status: string }) => [v.versionNumber, v.status])).toEqual([
      [3, 'ready'],
      [2, 'superseded'],
      [1, 'superseded'],
    ]);
    expect(await countRows('version_files', v2.body.version.id)).toBe(0);
    const retry = await alice.post(`/api/documents/${docId}/versions/${v2.body.version.id}/retry`);
    expect([retry.status, retry.body.error.code]).toEqual([409, 'CONFLICT']);
    expect(v3.status).toBe(202);
  });

  it('lets a worker whose lease was taken over write nothing and switch nothing in', async () => {
    const alice = await newUser();
    const v1 = await alice.upload({ name: 'lease.md', bytes: text('Lease one.') });
    await worker.drain();
    const docId = v1.body.document.id;
    const longText = Array.from({ length: 400 }, (_, i) => `Line ${i}: lease two.`).join('\n\n');
    const v2 = await alice.upload({ name: 'lease.md', bytes: text(longText) }, { mode: 'new_version', documentId: docId });
    const versionId = v2.body.version.id;

    // Worker A claims v2 and stalls mid-way through embedding.
    const stale = (await ingestQueue.claim(600))!;
    expect(stale.versionId).toBe(versionId);
    let release!: () => void;
    const paused = new Promise<void>((resolve) => (release = resolve));
    let reachedPause!: () => void;
    const atPause = new Promise<void>((resolve) => (reachedPause = resolve));
    embedder.beforeBatch = async () => {
      if (embedder.calls === 2) {
        reachedPause();
        await paused;
      }
    };
    const staleRun = processVersion(deps, stale);
    await atPause;

    // Its lease expires and worker B takes the job over.
    await owner.query("UPDATE ingest_jobs SET locked_until = now() - interval '1 second' WHERE version_id = $1", [versionId]);
    const fresh = (await ingestQueue.claim(600))!;
    expect(fresh.versionId).toBe(versionId);
    expect(fresh.lease).not.toBe(stale.lease);
    // A's heartbeat now fails, and A gets no further.
    expect(await ingestQueue.extend(stale, 600)).toBe(false);
    release();
    expect(await staleRun).toBe('done');
    expect((await alice.get(`/api/documents/${docId}`)).body.document.current.versionNumber).toBe(1);

    // B does the whole job properly.
    embedder.beforeBatch = null;
    expect(await processVersion(deps, fresh)).toBe('done');
    await ingestQueue.complete(fresh);
    const { rows } = await owner.query<{ status: string; chunk_count: number }>(
      'SELECT status, chunk_count FROM document_versions WHERE id = $1',
      [versionId],
    );
    expect(rows[0]!.status).toBe('ready');
    expect(await countRows('chunks', versionId)).toBe(rows[0]!.chunk_count);
    expect(await countRows('chunks', v1.body.version.id)).toBe(0);
    expect((await searchableContent(alice.userId, docId)).join(' ')).toContain('lease two');
  });

  it('fails a job that keeps crashing the process instead of retrying it forever', async () => {
    const alice = await newUser();
    const upload = await alice.upload({ name: 'poison.md', bytes: text('Imagine this file crashes the parser.') });
    // Three claims already ended in a crash (no catch block ever ran).
    await owner.query('UPDATE ingest_jobs SET attempts = 3 WHERE version_id = $1', [upload.body.version.id]);
    expect(await worker.drain()).toBe(1);
    const doc = (await alice.get(`/api/documents/${upload.body.document.id}`)).body.document;
    expect(doc.pending).toMatchObject({ status: 'failed', error: expect.stringContaining('stopped the processor') });
    expect(await countRows('ingest_jobs', upload.body.version.id)).toBe(0);
  });
});

describe('deletion (invariant 5)', () => {
  async function traces(documentId: string, versionIds: string[]): Promise<Record<string, number>> {
    const count = async (sql: string, param: unknown) => (await owner.query(sql, [param])).rowCount ?? 0;
    return {
      documents: await count('SELECT 1 FROM documents WHERE id = $1', documentId),
      versions: await count('SELECT 1 FROM document_versions WHERE document_id = $1', documentId),
      files: await count('SELECT 1 FROM version_files WHERE version_id = ANY($1)', versionIds),
      chunks: await count('SELECT 1 FROM chunks WHERE document_id = $1', documentId),
      jobs: await count('SELECT 1 FROM ingest_jobs WHERE version_id = ANY($1)', versionIds),
    };
  }

  it('removes the document with every version, file, chunk and job', async () => {
    const alice = await newUser();
    const v1 = await alice.upload({ name: 'secret.md', bytes: text('The launch code is 1234.') });
    await worker.drain();
    const docId = v1.body.document.id;
    // A second version still waiting in the queue.
    const v2 = await alice.upload({ name: 'secret.md', bytes: text('The launch code is 5678.') }, { mode: 'new_version', documentId: docId });
    const ids = [v1.body.version.id, v2.body.version.id];
    expect(Object.values(await traces(docId, ids)).every((n) => n > 0)).toBe(true);

    const deleted = await alice.delete(`/api/documents/${docId}`);
    expect(deleted.status).toBe(204);
    expect(await traces(docId, ids)).toEqual({ documents: 0, versions: 0, files: 0, chunks: 0, jobs: 0 });
    expect((await alice.get(`/api/documents/${docId}`)).status).toBe(404);
    expect((await alice.delete(`/api/documents/${docId}`)).status).toBe(404);
  });

  it('stops processing cleanly when the document is deleted mid-way', async () => {
    const alice = await newUser();
    const longText = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} about deletion.`).join('\n\n');
    const v1 = await alice.upload({ name: 'gone.md', bytes: text(longText) });
    const docId = v1.body.document.id;
    embedder.beforeBatch = async () => {
      if (embedder.calls === 2) await alice.delete(`/api/documents/${docId}`);
    };
    await worker.drain();
    expect(await traces(docId, [v1.body.version.id])).toEqual({ documents: 0, versions: 0, files: 0, chunks: 0, jobs: 0 });
  });

  it('sends nothing more to the model once the document is deleted', async () => {
    const alice = await newUser();
    // Three scanned pages: each would go to the vision model.
    const upload = await alice.upload({ name: 'scans.pdf', bytes: buildPdf([{ image: true }, { image: true }, { image: true }]) });
    const docId = upload.body.document.id;
    let modelCalls = 0;
    const llm: Llm = {
      available: true,
      async complete() {
        modelCalls += 1;
        if (modelCalls === 1) expect((await alice.delete(`/api/documents/${docId}`)).status).toBe(204);
        return '| A | B |\n| --- | --- |\n| 1 | 2 |';
      },
    };
    const visionWorker = new IngestWorker(
      { ...deps, llm, settings: { ...deps.settings, visionEnabled: true, visionMaxPages: 10 } },
      { concurrency: 1, logger: createLogger('silent') },
    );
    await visionWorker.drain();
    expect(modelCalls).toBe(1);
    expect(await traces(docId, [upload.body.version.id])).toEqual({ documents: 0, versions: 0, files: 0, chunks: 0, jobs: 0 });
  });
});

describe('reading a document (GET /:id/text)', () => {
  it('shows only the current version, in order, and nothing of the version it replaced', async () => {
    const alice = await newUser();
    const first = await alice.upload({ name: 'leave.md', bytes: text('Annual leave is 20 days.') });
    const docId = first.body.document.id;

    // Nothing is readable until a version is ready.
    const early = await alice.get(`/api/documents/${docId}/text`);
    expect(early.status).toBe(200);
    expect(early.body).toEqual({ documentId: docId, name: 'leave.md', version: null, total: 0, passages: [], nextFrom: null });

    await worker.drain();
    const v1 = await alice.get(`/api/documents/${docId}/text`);
    expect(v1.body.version).toMatchObject({ versionNumber: 1, fileType: 'md' });
    expect(v1.body.passages).toEqual([
      { n: 1, kind: 'text', section: 'Handbook', pageStart: null, pageEnd: null, fromImage: false, text: chunkOf('Annual leave is 20 days.') },
    ]);

    await alice.upload({ name: 'leave.md', bytes: text('Annual leave is 25 days.') }, { mode: 'new_version', documentId: docId });
    await worker.drain();
    const v2 = await alice.get(`/api/documents/${docId}/text`);
    expect(v2.body.version.versionNumber).toBe(2);
    expect(v2.body.passages.map((p: { text: string }) => p.text)).toEqual([chunkOf('Annual leave is 25 days.')]);
    expect(JSON.stringify(v2.body)).not.toContain('20 days');
  });

  it('comes a page at a time and rejects a bad starting point', async () => {
    const alice = await newUser();
    const sections = Array.from({ length: 70 }, (_, i) => `## Rule ${i + 1}\n\nRule number ${i + 1} applies on weekdays.`).join('\n\n');
    const upload = await alice.upload({ name: 'rules.md', bytes: `# Rules\n\n${sections}\n` });
    await worker.drain();
    const docId = upload.body.document.id;

    const page1 = await alice.get(`/api/documents/${docId}/text`);
    expect(page1.body.total).toBeGreaterThan(60);
    expect(page1.body.passages).toHaveLength(60);
    expect(page1.body.passages.map((p: { n: number }) => p.n)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    expect(page1.body.nextFrom).toBe(60);

    const page2 = await alice.get(`/api/documents/${docId}/text?from=60`);
    expect(page2.body.passages[0].n).toBe(61);
    expect(page2.body.passages).toHaveLength(page1.body.total - 60);
    expect(page2.body.nextFrom).toBeNull();
    expect(page2.body.passages.at(-1).text).toContain('Rule number 70 applies');

    for (const bad of ['-1', 'abc', '1.5']) {
      const response = await alice.get(`/api/documents/${docId}/text?from=${bad}`);
      expect(response.status, bad).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('isolation (invariant 1)', () => {
  it("gives another user 404 for everything about a document, even by exact id", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const upload = await alice.upload({ name: 'private.md', bytes: text('Alice salary is 90000.') });
    await worker.drain();
    const docId = upload.body.document.id;
    const versionId = upload.body.version.id;

    expect((await bob.get('/api/documents')).body.documents).toEqual([]);
    for (const response of [
      await bob.get(`/api/documents/${docId}`),
      await bob.download(`/api/documents/${docId}/file`).then((r) => ({ status: r.status })),
      await bob.get(`/api/documents/${docId}/text`),
      await bob.post(`/api/documents/${docId}/versions/${versionId}/retry`),
      await bob.delete(`/api/documents/${docId}`),
      await bob.upload({ name: 'private.md', bytes: text('Bob was here.') }, { mode: 'new_version', documentId: docId }),
    ]) {
      expect(response.status).toBe(404);
    }
    // Malformed ids are just not found, too.
    expect((await bob.get('/api/documents/not-a-uuid')).status).toBe(404);

    // Alice's document is untouched and still hers.
    const file = await alice.download(`/api/documents/${docId}/file`);
    expect(file.status).toBe(200);
    expect(file.bytes.toString('utf8')).toBe(text('Alice salary is 90000.'));
    expect(file.headers.get('content-disposition')).toContain('attachment');
    expect(await searchableContent(alice.userId, docId)).toEqual([chunkOf('Alice salary is 90000.')]);
    expect(await searchableContent(bob.userId, docId)).toEqual([]);
  });
});

describe('reading page images without holding the document back', () => {
  const tableRows = Array.from({ length: 12 }, (_, i) => [`Item ${i}`, `${i * 3}`, `${i}%`]);
  /** Page 1 is ordinary text; page 2 is table-heavy, so it is sent to the vision model. */
  const pdfWithTablePage = () =>
    buildPdf([
      { texts: lineTexts(['Shipping is free for orders over fifty euros.', 'Returns are accepted for thirty days.'], { top: 740 }) },
      { texts: tableTexts([['Item', 'Qty', 'Share'], ...tableRows], { top: 700, columns: [72, 250, 400] }) },
    ]);
  const VISION_TABLE = '| Item | Qty | Share |\n| --- | --- | --- |\n| Vision row | 99 | 1% |';
  const visionDeps = (llm: Llm, visionGraceMs: number) => ({
    ...deps,
    llm,
    settings: { ...deps.settings, visionEnabled: true, visionMaxPages: 10, visionGraceMs },
  });
  const isImage = (request: Parameters<Llm['complete']>[0]) => Array.isArray(request.messages[1]?.content);
  /** Never answers until it is told to stop, like a model call waiting out a rate limit. */
  const untilAborted = (signal?: AbortSignal) =>
    new Promise<string>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));

  it('uses a page image that arrives in time, and embeds only the chunks it changed', async () => {
    const alice = await newUser();
    const upload = await alice.upload({ name: 'shop.pdf', bytes: pdfWithTablePage() });
    const embedded: string[] = [];
    embedder.beforeBatch = async (texts) => {
      embedded.push(...texts);
    };
    const llm: Llm = {
      available: true,
      complete: async (request) => (isImage(request) ? VISION_TABLE : Promise.reject(new Error('no summary in this test'))),
    };
    await new IngestWorker(visionDeps(llm, 5_000), { concurrency: 1, logger: createLogger('silent') }).drain();

    const content = (await searchableContent(alice.userId, upload.body.document.id)).join('\n');
    expect(content).toContain('Vision row');
    expect(content).not.toContain('Item 7');
    expect(content).toContain('Shipping is free');
    // The page-1 text was embedded once, before the page image came back, and not again.
    expect(embedded.filter((t) => t.includes('Shipping is free'))).toHaveLength(1);
    expect(embedded.some((t) => t.includes('Item 7'))).toBe(true); // the draft, while waiting
    const { rows } = await owner.query('SELECT vision_pages FROM document_versions WHERE id = $1', [upload.body.version.id]);
    expect(rows[0].vision_pages).toBe(1);
  });

  it('keeps the PDF’s own text for a table page the model is too slow to read', async () => {
    const alice = await newUser();
    const upload = await alice.upload({ name: 'slow.pdf', bytes: pdfWithTablePage() });
    let stopped = 0;
    const llm: Llm = {
      available: true,
      complete: async (request) => {
        if (!isImage(request)) throw new Error('no summary in this test');
        try {
          return await untilAborted(request.signal);
        } finally {
          stopped += 1;
        }
      },
    };
    const started = Date.now();
    await new IngestWorker(visionDeps(llm, 150), { concurrency: 1, logger: createLogger('silent') }).drain();

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(stopped).toBe(1); // the model call was cancelled, not left running
    const content = (await searchableContent(alice.userId, upload.body.document.id)).join('\n');
    expect(content).toContain('Item 7');
    expect(content).not.toContain('Vision row');
    const { rows } = await owner.query('SELECT status, vision_pages FROM document_versions WHERE id = $1', [upload.body.version.id]);
    expect(rows[0]).toEqual({ status: 'ready', vision_pages: 0 });
  });

  it('always waits for scanned pages, which have no other text', async () => {
    const alice = await newUser();
    const upload = await alice.upload({ name: 'scan.pdf', bytes: buildPdf([{ image: true }]) });
    const llm: Llm = {
      available: true,
      async complete(request) {
        if (!isImage(request)) throw new Error('no summary in this test');
        await new Promise((resolve) => setTimeout(resolve, 300)); // longer than the grace below
        return 'The scanned letter confirms the delivery date.';
      },
    };
    await new IngestWorker(visionDeps(llm, 20), { concurrency: 1, logger: createLogger('silent') }).drain();

    expect((await searchableContent(alice.userId, upload.body.document.id)).join('\n')).toContain('confirms the delivery date');
  });
});
