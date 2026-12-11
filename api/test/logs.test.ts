/**
 * Proof for CLAUDE.md invariant 7 (and the "never reaches logs" part of invariant 6):
 * logs carry ids and counts only. Everything below runs with the real logger at its most
 * verbose level, captured in memory, through sign-up, a failed and a good login, uploads,
 * ingestion, a processing failure, an unexpected crash, an answered question and a failed
 * one; then the captured text is
 * searched for every secret and every piece of content that went in.
 */
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { noLlm } from '../src/ai/llm.js';
import { inProcessParser } from '../src/ingest/parser.js';
import { IngestWorker } from '../src/ingest/worker.js';
import { createLogger } from '../src/logger.js';
import { FakeEmbedder } from './fixtures/embedder.js';
import { fakeModels } from './fixtures/models.js';
import { buildPdf } from './fixtures/pdf.js';
import { ownerClient, startApp, TestClient, uniqueEmail, type RunningApp } from './helpers.js';

const captured: string[] = [];
const sink = new Writable({
  write(chunk, _encoding, done) {
    captured.push(String(chunk));
    done();
  },
});
const logger = createLogger('trace', sink);

let app: RunningApp;
const models = fakeModels();

beforeAll(async () => {
  app = await startApp({ logLevel: 'trace' }, logger, models);
});

afterAll(async () => {
  await app.close();
});

describe('logs', () => {
  it('never contain passwords, cookies, file names, document text or error messages from content', async () => {
    const owner = await ownerClient();
    await owner.query('DELETE FROM ingest_jobs');
    await owner.end();

    const email = uniqueEmail();
    const password = 'Pw-MARKER-q8v3-never-log';
    const client = new TestClient(app.baseUrl);
    expect((await client.post('/api/auth/signup', { email, password })).status).toBe(201);
    const session = [...client.cookies.values()][0]!;
    expect((await new TestClient(app.baseUrl).post('/api/auth/login', { email, password: 'Wrong-MARKER-pw-1' })).status).toBe(401);
    expect((await client.post('/api/auth/login', { email, password })).status).toBe(200);

    const content = 'CONTENT-MARKER-7f3a the secret merger is with Initech.';
    const ok = await client.upload({ name: 'NAME-MARKER-report.md', bytes: `# Notes\n\n${content}\n` });
    expect(ok.status).toBe(202);
    // A scan with no vision model: fails with a reason.
    const scan = await client.upload({ name: 'NAME-MARKER-scan.pdf', bytes: buildPdf([{ image: true }]) });
    expect(scan.status).toBe(202);
    // A malformed id and a bad request.
    await client.get('/api/documents/QUERY-MARKER-not-an-id');
    await client.post('/api/auth/login', { email: 'BODY-MARKER-not-an-email', password: 'x' });

    const embedder = new FakeEmbedder();
    const deps = {
      embedder,
      llm: noLlm,
      parser: inProcessParser,
      logger,
      settings: { fastModel: 'f', visionModel: 'v', visionEnabled: false, visionMaxPages: 0, maxPages: 50 },
    };
    await new IngestWorker(deps, { concurrency: 1, logger }).drain();

    // A question answered from the document, then one whose model call fails with an
    // error that quotes the document.
    const chat = await client.post('/api/chats', {});
    expect(chat.status).toBe(201);
    const chatId = chat.body.chat.id as string;
    models.llm.reply = () =>
      JSON.stringify({ sentences: [{ text: 'ANSWER-MARKER: the merger is with Initech.', citations: [{ source: 1, quote: 'the secret merger is with Initech' }] }] });
    const asked = await client.post(`/api/chats/${chatId}/messages`, { question: 'QUESTION-MARKER who is the secret merger with?' });
    expect(asked.body).toContain('"status":"verified"');
    models.llm.reply = () => {
      throw new Error(`model failed on: ${content}`);
    };
    const failed = await client.post(`/api/chats/${chatId}/messages`, { question: 'QUESTION-MARKER and the secret merger date?' });
    expect(failed.body).toContain('"status":"error"');

    // An unexpected crash whose message quotes the document.
    const crash = await client.upload({ name: 'NAME-MARKER-crash.md', bytes: `# Crash\n\n${content} (crash copy)\n` });
    expect(crash.status).toBe(202);
    embedder.beforeBatch = async () => {
      throw new Error(`embedding failed on: ${content}`);
    };
    await new IngestWorker(deps, { concurrency: 1, logger }).runOnce();

    const text = captured.join('');
    expect(text.length).toBeGreaterThan(0);
    expect(text).toContain('version processed'); // the logs did record the work...
    expect(text).toContain('processing error');
    expect(text).toContain('answer finished');
    expect(text).toContain('answer failed');
    for (const secret of [
      password,
      'Wrong-MARKER-pw-1',
      session,
      'CONTENT-MARKER',
      'Initech',
      'NAME-MARKER',
      'BODY-MARKER',
      'QUESTION-MARKER',
      'ANSWER-MARKER',
      'merger',
      email,
    ]) {
      expect(text, `log output contains ${secret}`).not.toContain(secret);
    }
  });
});
