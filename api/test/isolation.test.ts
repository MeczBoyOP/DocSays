/**
 * Isolation suite (CLAUDE.md invariant 1), end to end over HTTP against real Postgres.
 *
 * Alice has documents (a current version, a replaced one and a failed one), a chat with a
 * cited answer and a question limited to one document. Bob, signed in with his own
 * documents and chat, tries every route the API has with every id of Alice's he could know
 * or guess: document, version, chat and message ids, in upper case, swapped between
 * routes, and mixed with his own ids. He must not be able to list, read, search, chat over,
 * download, retry, replace or delete any of it, and every refusal must be a 404 identical
 * to the one for an id that never existed (never 403: the API does not confirm that
 * something exists). Afterwards Alice's data is exactly as it was.
 *
 * rls.test.ts proves the same at the database level; this file proves the routes add no
 * way around it.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { AnswerEvent } from '@docsays/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { noLlm, type CompletionRequest } from '../src/ai/llm.js';
import { inProcessParser } from '../src/ingest/parser.js';
import { IngestWorker } from '../src/ingest/worker.js';
import { createLogger } from '../src/logger.js';
import { fakeModels } from './fixtures/models.js';
import { ownerClient, signUp, startApp, TestClient, type RunningApp, type TestResponse } from './helpers.js';

let app: RunningApp;
let owner: pg.Client;
const models = fakeModels();

type User = TestClient & { userId: string };

/** Words that occur only in Alice's documents. None may ever reach Bob. */
const ALICE_SECRETS = ['zephyrine', '91,450', 'Larkspur'];
const ALICE_HANDBOOK = `# Alice handbook\n\nHoliday allowance is 30 days per year. The salary band for Larkspur engineers tops out at 91,450 euros. The codeword is zephyrine.\n`;
const ALICE_HANDBOOK_V1 = `# Alice handbook\n\nHoliday allowance is 28 days per year. The codeword is zephyrine.\n`;
const BOB_HANDBOOK = `# Bob handbook\n\nHoliday allowance is 20 days per year for contractors.\n`;

let alice: User;
let bob: User;
const ids = {
  aliceDoc: '',
  aliceOtherDoc: '',
  aliceCurrentVersion: '',
  aliceOldVersion: '',
  aliceFailedVersion: '',
  aliceChat: '',
  aliceMessage: '',
  bobDoc: '',
  bobVersion: '',
  bobChat: '',
};

function worker(): IngestWorker {
  return new IngestWorker(
    {
      embedder: models.embedder,
      llm: noLlm,
      parser: inProcessParser,
      logger: createLogger('silent'),
      settings: { fastModel: 'f', visionModel: 'v', visionEnabled: false, visionMaxPages: 0, maxPages: 50 },
    },
    { concurrency: 1, logger: createLogger('silent') },
  );
}

async function newUser(): Promise<User> {
  const client = new TestClient(app.baseUrl);
  const { userId } = await signUp(client);
  return Object.assign(client, { userId });
}

function parseEvents(text: string): AnswerEvent[] {
  return text
    .split('\n\n')
    .map((block) =>
      block
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => line.slice(6))
        .join('\n'),
    )
    .filter(Boolean)
    .map((data) => JSON.parse(data) as AnswerEvent);
}

function sourcesOf(request: CompletionRequest): string {
  const user = request.messages[1]?.content;
  return typeof user === 'string' ? user : '';
}

/** The model cites whichever source holds `needle`, quoting `quote`. */
function modelQuotes(text: string, needle: string, quote: string): void {
  models.llm.reply = (request) => {
    const sources = [...sourcesOf(request).matchAll(/<source id="(\d+)"[^>]*>\n([\s\S]*?)\n<\/source>/g)];
    const source = Number(sources.find((match) => match[2]!.includes(needle))?.[1] ?? 1);
    return JSON.stringify({ not_found: false, sentences: [{ text, citations: [{ source, quote }] }] });
  };
}

/** Everything about Alice that Bob could see if isolation failed, as one string. */
async function aliceSnapshot(): Promise<string> {
  const list = await alice.get('/api/documents');
  const doc = await alice.get(`/api/documents/${ids.aliceDoc}`);
  const chat = await alice.get(`/api/chats/${ids.aliceChat}`);
  const chats = await alice.get('/api/chats');
  const file = await alice.download(`/api/documents/${ids.aliceDoc}/file`);
  return JSON.stringify([list.body, doc.body, chat.body, chats.body, file.status, file.bytes.toString('utf8')]);
}

beforeAll(async () => {
  app = await startApp({}, createLogger('silent'), models);
  owner = await ownerClient();
  await owner.query('DELETE FROM ingest_jobs');
  alice = await newUser();
  bob = await newUser();

  // Alice: v1 then v2 of her handbook (v1 is replaced), a second document, and a third
  // version that failed.
  const v1 = await alice.upload({ name: 'handbook.md', bytes: ALICE_HANDBOOK_V1 });
  await worker().drain();
  ids.aliceDoc = v1.body.document.id;
  ids.aliceOldVersion = v1.body.version.id;
  const v2 = await alice.upload({ name: 'handbook.md', bytes: ALICE_HANDBOOK }, { mode: 'new_version', documentId: ids.aliceDoc });
  await worker().drain();
  ids.aliceCurrentVersion = v2.body.version.id;
  const other = await alice.upload({ name: 'pay-bands.md', bytes: '# Pay bands\n\nLarkspur band four is reviewed every March.\n' });
  await worker().drain();
  ids.aliceOtherDoc = other.body.document.id;
  const v3 = await alice.upload({ name: 'handbook.md', bytes: `${ALICE_HANDBOOK}\nDraft.\n` }, { mode: 'new_version', documentId: ids.aliceDoc });
  ids.aliceFailedVersion = v3.body.version.id;
  await owner.query('DELETE FROM ingest_jobs WHERE version_id = $1', [ids.aliceFailedVersion]);
  await owner.query("UPDATE document_versions SET status = 'failed', error = 'Could not read this file.' WHERE id = $1", [
    ids.aliceFailedVersion,
  ]);

  // Alice's chat: a cited answer, asked of her handbook only.
  ids.aliceChat = (await alice.post('/api/chats', {})).body.chat.id;
  modelQuotes('Alice gets 30 days of holiday.', 'zephyrine', 'Holiday allowance is 30 days per year');
  const asked = await alice.post(`/api/chats/${ids.aliceChat}/messages`, {
    question: 'What is the holiday allowance?',
    documentIds: [ids.aliceDoc],
  });
  const done = parseEvents(asked.body as string).find((e): e is Extract<AnswerEvent, { type: 'done' }> => e.type === 'done');
  expect(done?.message.status).toBe('verified');
  ids.aliceMessage = done!.message.id;

  // Bob has his own things, so his lists are filtered rather than simply empty.
  const bobUpload = await bob.upload({ name: 'handbook.md', bytes: BOB_HANDBOOK });
  await worker().drain();
  ids.bobDoc = bobUpload.body.document.id;
  ids.bobVersion = bobUpload.body.version.id;
  ids.bobChat = (await bob.post('/api/chats', {})).body.chat.id;
  models.llm.calls.length = 0;
});

afterAll(async () => {
  await owner.end();
  await app.close();
});

/** A request Bob can make, given the id he is trying. */
type Attempt = { label: string; send: (id: string) => Promise<TestResponse> };


function documentAttempts(): Attempt[] {
  return [
    { label: 'read a document', send: (id) => bob.get(`/api/documents/${id}`) },
    { label: 'download its file', send: (id) => bob.get(`/api/documents/${id}/file`) },
    { label: 'read its text', send: (id) => bob.get(`/api/documents/${id}/text`) },
    { label: 'delete it', send: (id) => bob.delete(`/api/documents/${id}`) },
    {
      label: 'upload a new version into it',
      send: (id) => bob.upload({ name: 'handbook.md', bytes: `# Planted\n\n${randomUUID()}\n` }, { mode: 'new_version', documentId: id }),
    },
    { label: 'retry its failed version', send: (id) => bob.post(`/api/documents/${id}/versions/${ids.aliceFailedVersion}/retry`) },
    { label: 'ask about it', send: (id) => bob.post(`/api/chats/${ids.bobChat}/messages`, { question: 'What is the codeword?', documentIds: [id] }) },
    {
      label: 'ask about it alongside his own document',
      send: (id) => bob.post(`/api/chats/${ids.bobChat}/messages`, { question: 'What is the codeword?', documentIds: [ids.bobDoc, id] }),
    },
  ];
}

function chatAttempts(): Attempt[] {
  return [
    { label: 'read a chat', send: (id) => bob.get(`/api/chats/${id}`) },
    { label: 'delete it', send: (id) => bob.delete(`/api/chats/${id}`) },
    { label: 'ask a question in it', send: (id) => bob.post(`/api/chats/${id}/messages`, { question: 'What did Alice ask?' }) },
  ];
}

/** The error body without its per-request id. */
function shape(response: TestResponse): unknown {
  const { requestId, ...rest } = (response.body as { error: Record<string, unknown> }).error;
  expect(typeof requestId).toBe('string');
  return rest;
}

async function expectIndistinguishable(label: string, attempt: Attempt, aliceId: string): Promise<void> {
  const real = await attempt.send(aliceId);
  const invented = await attempt.send(randomUUID());
  expect(real.status, `${label}: Alice's id`).toBe(404);
  expect(invented.status, `${label}: invented id`).toBe(404);
  expect(shape(real), label).toEqual(shape(invented));
  expect(real.headers.get('content-type'), label).toBe(invented.headers.get('content-type'));
  expect(real.headers.get('content-length'), label).toBe(invented.headers.get('content-length'));
  for (const secret of ALICE_SECRETS) expect(JSON.stringify(real.body), label).not.toContain(secret);
}

describe("another user's documents and chats (invariant 1)", () => {
  let before: string;
  beforeAll(async () => {
    before = await aliceSnapshot();
  });

  it('never appear in his lists', async () => {
    const documents = await bob.get('/api/documents');
    const chats = await bob.get('/api/chats');
    expect(documents.body.documents.map((d: { id: string }) => d.id)).toEqual([ids.bobDoc]);
    expect(chats.body.chats.map((c: { id: string }) => c.id)).toEqual([ids.bobChat]);
    const text = JSON.stringify([documents.body, chats.body]);
    for (const id of [ids.aliceDoc, ids.aliceOtherDoc, ids.aliceChat, ids.aliceCurrentVersion]) expect(text).not.toContain(id);
    for (const secret of ALICE_SECRETS) expect(text).not.toContain(secret);
  });

  it('are "not found" by exact id on every route, exactly like ids that never existed', async () => {
    for (const attempt of documentAttempts()) {
      for (const docId of [ids.aliceDoc, ids.aliceOtherDoc]) {
        await expectIndistinguishable(`${attempt.label} (${docId === ids.aliceDoc ? 'handbook' : 'pay bands'})`, attempt, docId);
      }
    }
    for (const attempt of chatAttempts()) await expectIndistinguishable(attempt.label, attempt, ids.aliceChat);
  });

  it('stay "not found" when he guesses: upper case, ids swapped between kinds, and his own ids mixed with hers', async () => {
    // Upper case is the same UUID to Postgres; it must not open a second path.
    for (const attempt of documentAttempts()) await expectIndistinguishable(`${attempt.label}, upper case`, attempt, ids.aliceDoc.toUpperCase());
    for (const attempt of chatAttempts()) await expectIndistinguishable(`${attempt.label}, upper case`, attempt, ids.aliceChat.toUpperCase());

    // Any of Alice's ids tried where another kind of id belongs.
    const hers = [ids.aliceCurrentVersion, ids.aliceOldVersion, ids.aliceFailedVersion, ids.aliceMessage, ids.aliceChat, ids.aliceDoc];
    for (const id of hers) {
      for (const attempt of [...documentAttempts(), ...chatAttempts()]) {
        const response = await attempt.send(id);
        expect(response.status, `${attempt.label} with ${id}`).toBe(404);
      }
    }

    // Retry pairs: his document with her version, her document with his version.
    for (const [doc, version] of [
      [ids.bobDoc, ids.aliceFailedVersion],
      [ids.bobDoc, ids.aliceCurrentVersion],
      [ids.aliceDoc, ids.bobVersion],
      [ids.aliceDoc, ids.aliceFailedVersion],
    ]) {
      const response = await bob.post(`/api/documents/${doc}/versions/${version}/retry`);
      expect(response.status, `retry ${doc}/${version}`).toBe(404);
    }

    // A burst of invented ids: all the same 404, none a 403.
    const statuses = new Set<number>();
    for (let i = 0; i < 25; i += 1) {
      statuses.add((await bob.get(`/api/documents/${randomUUID()}`)).status);
      statuses.add((await bob.download(`/api/documents/${randomUUID()}/file`)).status);
      statuses.add((await bob.get(`/api/chats/${randomUUID()}`)).status);
    }
    expect([...statuses]).toEqual([404]);
  });

  it('are never searched: his questions see only his own passages, and spelling help uses only his words', async () => {
    modelQuotes('Contractors get 20 days of holiday.', 'contractors', 'Holiday allowance is 20 days per year for contractors');
    const response = await bob.post(`/api/chats/${ids.bobChat}/messages`, { question: 'What is the holiday allowance?' });
    expect(response.status).toBe(200);
    const done = parseEvents(response.body as string).find((e): e is Extract<AnswerEvent, { type: 'done' }> => e.type === 'done');
    expect(done?.message.status).toBe('verified');
    expect(done?.message.citations.map((c) => c.documentId)).toEqual([ids.bobDoc]);

    // What the model was shown: Bob's handbook, nothing of Alice's.
    expect(models.llm.calls.length).toBeGreaterThan(0);
    const shown = models.llm.calls.map(sourcesOf).join('\n');
    expect(shown).toContain('contractors');
    for (const secret of [...ALICE_SECRETS, '30 days', '28 days']) expect(shown).not.toContain(secret);

    // A question only Alice's documents could answer, misspelt, in a fresh chat: it is not
    // corrected towards her words, and nothing of hers reaches Bob or the model.
    models.llm.calls.length = 0;
    models.llm.reply = () => JSON.stringify({ not_found: true, sentences: [] });
    const chatId = (await bob.post('/api/chats', {})).body.chat.id;
    const misspelt = await bob.post(`/api/chats/${chatId}/messages`, { question: 'What is the zephyrin codeword for Larkspor?' });
    expect(misspelt.status).toBe(200);
    const events = parseEvents(misspelt.body as string);
    expect(events.find((e) => e.type === 'done')).toMatchObject({ message: { status: 'not_found' } });
    const text =
      JSON.stringify(events) + JSON.stringify((await bob.get(`/api/chats/${chatId}`)).body) + models.llm.calls.map(sourcesOf).join('\n');
    for (const secret of ALICE_SECRETS) expect(text).not.toContain(secret);
    await bob.delete(`/api/chats/${chatId}`);
  });

  it('are not revealed by uploading the same file under the same name', async () => {
    // A per-user duplicate check, and a per-user name check: no 409 that would confirm
    // Alice has this file or a document of this name.
    const same = await bob.upload({ name: 'handbook.md', bytes: ALICE_HANDBOOK }, { mode: 'separate' });
    expect(same.status).toBe(202);
    const sameName = await bob.upload({ name: 'pay-bands.md', bytes: '# Bob pay\n\nNothing here.\n' });
    expect(sameName.status).toBe(202);
    await worker().drain();
    expect((await bob.get('/api/documents')).body.documents).toHaveLength(3);
  });

  it('refuse a request with no session the same way for every id', async () => {
    const stranger = new TestClient(app.baseUrl);
    for (const path of [
      '/api/documents',
      `/api/documents/${ids.aliceDoc}`,
      `/api/documents/${randomUUID()}`,
      `/api/documents/${ids.aliceDoc}/file`,
      `/api/documents/${ids.aliceDoc}/text`,
      '/api/chats',
      `/api/chats/${ids.aliceChat}`,
      `/api/chats/${randomUUID()}`,
    ]) {
      const response = await stranger.get(path);
      expect(response.status, path).toBe(401);
      expect(response.body.error.code, path).toBe('UNAUTHORIZED');
    }
  });

  it('are left exactly as they were, and still work for their owner', async () => {
    expect(await aliceSnapshot()).toBe(before);
    // The routes Bob was refused do work for Alice, so the 404s were not a broken route.
    const file = await alice.download(`/api/documents/${ids.aliceDoc}/file`);
    expect(file.status).toBe(200);
    expect(file.bytes.toString('utf8')).toBe(ALICE_HANDBOOK);
    expect((await alice.post(`/api/documents/${ids.aliceDoc}/versions/${ids.aliceFailedVersion}/retry`)).status).toBe(202);
  });
});
