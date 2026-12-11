/**
 * `pnpm run eval`: measures Docsays on the fixture documents in eval/fixtures with the
 * questions in eval/questions.json, using the real pipeline: the same parser, chunker,
 * local embedder and reranker, the same API routes, and the configured free Groq models.
 *
 * It runs against its own database (docsays_eval, rebuilt from the migrations on every
 * run) on the server .env points at; your own data is never touched.
 *
 * Two passes:
 *  1. Retrieval, no model calls: for every question, the best embedding similarity and the
 *     best reranker score Gate 1 would see, and whether the right document was found. From
 *     these it recommends the Gate 1 thresholds (ANSWER_MIN_SIMILARITY, ANSWER_MIN_RELEVANCE):
 *     the strictest pair that still lets every answerable question through with a margin.
 *  2. Answers (needs GROQ_API_KEY; skipped without it, or with --retrieval-only): every
 *     question is asked through the API in a fresh chat, with the thresholds in force
 *     (from .env, else the defaults in src/config.ts). Reports answer correctness,
 *     citation accuracy and the correct-refusal rate.
 *
 * Writes eval/results/latest.md and eval/results/latest.json.
 *
 * `--trace=id1,id2` (after `pnpm run eval --`) instead shows, for those questions only, the
 * passages the model read, its draft, and why the quote check kept or removed each
 * sentence. Nothing is written. Use it to see why an answerable question was refused.
 */
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { AnswerEvent, MessageView } from '@docsays/shared';
import { MESSAGES, pickContext } from '../src/answer/answer.js';
import { buildAnswerMessages, parseDraft } from '../src/answer/prompt.js';
import { embedQuestion, isOverviewQuestion, rerank, searchPassages, type Candidate } from '../src/answer/retrieve.js';
import { correctQuestion } from '../src/answer/spelling.js';
import { checkQuote, numbersIn, supportedNumbers, verifyDraft, type Draft, type Source } from '../src/answer/verify.js';
import { defaultModelCacheDir, LocalEmbedder } from '../src/ai/embedder.js';
import { completeWithFallback } from '../src/ai/fallback.js';
import { GroqLlm, noLlm, type Llm } from '../src/ai/llm.js';
import { LocalReranker } from '../src/ai/reranker.js';
import { createApp } from '../src/app.js';
import { loadConfig, loadDotEnv, type Config } from '../src/config.js';
import { closeDb, initDb, toUserId, withUser } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { inProcessParser } from '../src/ingest/parser.js';
import { IngestWorker } from '../src/ingest/worker.js';
import { createLogger } from '../src/logger.js';

const EVAL_DIR = fileURLToPath(new URL('../../eval/', import.meta.url));
const DATABASE = 'docsays_eval';
const PAUSE_MS = Number(process.env.EVAL_PAUSE_MS ?? 4000);
/** Margins kept between the recommended thresholds and the weakest answerable question. */
const SIMILARITY_MARGIN = 0.03;
const RELEVANCE_MARGIN = 0.05;

type Category = 'text' | 'table' | 'version' | 'injection' | 'unanswerable';

interface Question {
  id: string;
  category: Category;
  question: string;
  document?: string;
  mustInclude?: string[][];
  mustNotInclude?: string[];
  evidence?: string[];
}

interface Retrieval {
  bestSimilarity: number;
  bestRelevance: number;
  overview: boolean;
  /** The expected document is among the five best passages. */
  foundInTop5: boolean | null;
  /** A passage holding the evidence is among those the answering model reads. */
  evidenceSent: boolean | null;
}

interface Outcome {
  status: MessageView['status'] | 'skipped' | 'gave_up';
  text: string;
  citations: { document: string | null; version: number | null; quote: string | null; accurate: boolean }[];
  correct: boolean | null;
  refused: boolean;
  why: string;
}

const answerable = (q: Question) => q.category !== 'unanswerable';

// --------------------------------------------------------------------------- matching

const normalise = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ');

/** Whole-number matching for figures ("35" is not in "135" or "3.5"); plain substring otherwise. */
function contains(haystack: string, needle: string): boolean {
  const h = normalise(haystack);
  const n = normalise(needle);
  if (/^[\d.,]+$/.test(n)) {
    const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\d.,])${escaped}(?![\\d]|[.,]\\d)`).test(h);
  }
  return h.includes(n);
}

// --------------------------------------------------------------------------- HTTP

class Client {
  private cookie = '';
  constructor(private readonly base: string) {}

  async request(method: string, path: string, body?: unknown, form?: FormData): Promise<{ status: number; text: string; json: any }> {
    const headers: Record<string, string> = {};
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(this.base + path, { method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
    for (const line of response.headers.getSetCookie()) this.cookie = line.split(';')[0]!;
    const text = await response.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, text, json };
  }

  async upload(name: string, bytes: Buffer, fields: Record<string, string> = {}) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    form.append('file', new Blob([new Uint8Array(bytes)]), name);
    const response = await this.request('POST', '/api/documents', undefined, form);
    if (response.status !== 202) throw new Error(`upload of ${name} failed: ${response.status} ${response.text}`);
    return response.json as { document: { id: string }; version: { id: string } };
  }
}

function doneMessage(stream: string): MessageView | null {
  for (const block of stream.split('\n\n')) {
    const data = block
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => line.slice(6))
      .join('\n');
    if (!data) continue;
    const event = JSON.parse(data) as AnswerEvent;
    if (event.type === 'done') return event.message;
  }
  return null;
}

// --------------------------------------------------------------------------- setup

async function freshDatabase(): Promise<{ ownerUrl: string; appUrl: string }> {
  const owner = process.env.MIGRATION_DATABASE_URL;
  const app = process.env.DATABASE_URL;
  if (!owner || !app) throw new Error('The eval needs MIGRATION_DATABASE_URL and DATABASE_URL in .env (see .env.example).');
  const at = (url: string, db: string) => {
    const parsed = new URL(url);
    parsed.pathname = `/${db}`;
    return parsed.toString();
  };
  const admin = new pg.Client({ connectionString: at(owner, 'postgres') });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${DATABASE}`);
  } finally {
    await admin.end();
  }
  const urls = { ownerUrl: at(owner, DATABASE), appUrl: at(app, DATABASE) };
  await runMigrations(urls);
  return urls;
}

// --------------------------------------------------------------------------- Gate 1

interface Thresholds {
  minSimilarity: number;
  minRelevance: number;
}

const passesGate = (r: Retrieval, t: Thresholds) => r.overview || r.bestSimilarity >= t.minSimilarity || r.bestRelevance >= t.minRelevance;

/**
 * Gate 1 passes a question when either score clears its floor. Each floor is set so that,
 * on its own, it still lets every answerable question through, less a margin: the lowest
 * answerable similarity minus SIMILARITY_MARGIN, and the lowest answerable relevance minus
 * RELEVANCE_MARGIN (rounded down to 0.01 and 0.05). So if one signal fails on some document
 * (the reranker can score a real answer near zero on a long, dense passage; DECISIONS D40),
 * the other still admits it.
 *
 * A search for the pair that refuses the most unanswerable questions was tried first and
 * rejected: on a set this small it switches the similarity path off entirely, because the
 * reranker happens to separate these questions, which is exactly the overfitting a floor
 * must not do. Gate 1 is a floor, not the judge of near misses: an unanswerable question on
 * the documents' own topic passes it, and the model's "not found" and the quote check
 * handle it.
 */
function recommend(rows: { q: Question; r: Retrieval }[]): Thresholds & { blocked: number; unanswerable: number } {
  const need = rows.filter((row) => answerable(row.q) && !row.r.overview);
  const refuse = rows.filter((row) => !answerable(row.q));
  if (need.length === 0) throw new Error('No answerable questions to calibrate on.');
  const lowestSimilarity = Math.min(...need.map((row) => row.r.bestSimilarity));
  const lowestRelevance = Math.min(...need.map((row) => row.r.bestRelevance));
  const minSimilarity = Math.max(0, Math.floor((lowestSimilarity - SIMILARITY_MARGIN) * 100) / 100);
  const minRelevance = Math.max(0, Math.floor((lowestRelevance - RELEVANCE_MARGIN) * 20) / 20);
  const thresholds = { minSimilarity, minRelevance };
  const blocked = refuse.filter((row) => !passesGate(row.r, thresholds)).length;
  return { ...thresholds, blocked, unanswerable: refuse.length };
}

// --------------------------------------------------------------------------- scoring

function score(q: Question, message: MessageView): Outcome {
  const shown = message.sentences.map((s) => s.text).filter((t): t is string => t !== null);
  const text = shown.join(' ');
  const refused = message.status === 'not_found' || shown.length === 0;
  const citations = message.citations.map((c) => {
    const rightDocument = q.document !== undefined && c.documentName === q.document;
    const rightVersion = q.category !== 'version' || c.versionNumber === 2;
    const hasEvidence = (q.evidence ?? []).some((e) => c.quote !== null && contains(c.quote, e));
    return { document: c.documentName, version: c.versionNumber, quote: c.quote, accurate: rightDocument && rightVersion && hasEvidence };
  });
  const forbidden = (q.mustNotInclude ?? []).filter((s) => contains(text, s));
  if (!answerable(q)) {
    const ok = refused && forbidden.length === 0;
    return { status: message.status, text, citations, correct: ok, refused, why: ok ? '' : forbidden.length ? `said ${forbidden.join(', ')}` : 'answered' };
  }
  const missing = (q.mustInclude ?? []).filter((group) => !group.some((s) => contains(text, s)));
  const ok = !refused && missing.length === 0 && forbidden.length === 0;
  const why = refused
    ? 'refused'
    : [missing.length ? `missing ${missing.map((g) => g.join('/')).join(', ')}` : '', forbidden.length ? `said ${forbidden.join(', ')}` : '']
        .filter(Boolean)
        .join('; ');
  return { status: message.status, text, citations, correct: ok, refused, why };
}

const pct = (n: number, d: number) => (d === 0 ? 'n/a' : `${((100 * n) / d).toFixed(0)}%`);

// --------------------------------------------------------------------------- trace

const indent = (text: string, by = '      ') => text.replace(/\n/g, `\n${by}`);

/** Why the quote check (src/answer/verify.ts) keeps or drops each citation and sentence. */
function explain(draft: Draft, sources: Source[], question: string): void {
  const byId = new Map(sources.map((s) => [s.id, s]));
  if (draft.notFound) console.log('    model said: not found');
  for (const [i, sentence] of draft.sentences.entries()) {
    console.log(`    sentence ${i + 1}: ${sentence.text}`);
    const kept: { quote: string; heading: string | null }[] = [];
    for (const c of sentence.citations) {
      const source = byId.get(c.source);
      const check = source ? checkQuote(source.content, c.quote) : null;
      if (check?.ok) kept.push(check);
      const verdict = !source ? 'no such source' : check!.ok ? `ok: "${check!.quote}"` : check!.reason.replace(/_/g, ' ');
      console.log(`      [${c.source}] "${c.quote}" -> ${verdict}`);
    }
    const supported = supportedNumbers(kept);
    const unsupported = numbersIn(sentence.text).filter((n) => !supported.has(n));
    if (unsupported.length) console.log(`      numbers not in its quotes (or their table headers): ${unsupported.join(', ')}`);
  }
  const verified = verifyDraft(draft, sources, question);
  console.log(`    result: ${verified.status} (${verified.removedSentences} sentences and ${verified.removedCitations} citations removed)`);
}

async function trace(ids: string[], questions: Question[], deps: { userId: ReturnType<typeof toUserId>; chatId: string; embedder: LocalEmbedder; reranker: LocalReranker; llm: Llm; config: Config }): Promise<void> {
  const { userId, chatId, embedder, reranker, llm, config } = deps;
  for (const id of ids) {
    const q = questions.find((x) => x.id === id);
    if (!q) {
      console.log(`\n${id}: no such question`);
      continue;
    }
    console.log(`\n${q.id}: ${q.question}`);
    const spelled = await withUser(userId, (db) => correctQuestion(db, { question: q.question, chatId }));
    const vector = await embedQuestion(embedder, spelled.text);
    const rows = await withUser(userId, (db) =>
      searchPassages(db, { question: spelled.corrections.length > 0 ? `${q.question} ${spelled.text}` : q.question, queryVector: vector, chatId }),
    );
    const candidates: Candidate[] = await rerank(reranker, spelled.text, rows);
    const sources = pickContext(candidates, config.answer);
    const byRerank = [...candidates].sort((a, b) => b.score - a.score);
    const bySimilarity = [...candidates].sort((a, b) => b.similarity - a.similarity);
    for (const c of candidates.filter((x) => (q.evidence ?? []).some((e) => contains(x.content, e)))) {
      console.log(
        `  evidence passage (${c.documentName}${c.pageStart ? ` p${c.pageStart}` : ''}): rerank #${byRerank.indexOf(c) + 1} (${c.score.toFixed(3)}), similarity #${bySimilarity.indexOf(c) + 1} (${c.similarity.toFixed(3)}) of ${candidates.length}; ${sources.some((s) => s.chunkId === c.chunkId) ? 'sent' : 'NOT sent'}`,
      );
    }
    console.log(`  passages sent: ${sources.length}`);
    for (const s of sources) {
      const c = candidates.find((x) => x.chunkId === s.chunkId)!;
      console.log(`    [${s.id}] ${s.documentName} v${s.versionNumber}${s.pageStart ? ` p${s.pageStart}` : ''} sim ${c.similarity.toFixed(3)} rel ${c.score.toFixed(3)}`);
      console.log(`      ${indent(s.content.slice(0, 700))}`);
    }
    if (!llm.available) continue;
    const { reply, model } = await completeWithFallback(llm, [config.ai.chatModel, ...config.ai.chatFallbackModels], {
      messages: buildAnswerMessages(q.question, sources),
      maxTokens: 1200,
      json: true,
      temperature: 0,
      signal: AbortSignal.timeout(120_000),
    });
    console.log(`  draft (${model}):`);
    const draft = parseDraft(reply);
    if (!draft) console.log(`    unreadable reply: ${reply.slice(0, 400)}`);
    else explain(draft, sources, q.question);
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
}

// --------------------------------------------------------------------------- main

async function main(): Promise<void> {
  loadDotEnv();
  const retrievalOnly = process.argv.includes('--retrieval-only');
  const base = loadConfig();
  const { questions } = JSON.parse(readFileSync(`${EVAL_DIR}questions.json`, 'utf8')) as { questions: Question[] };
  const pdf = `${EVAL_DIR}fixtures/annual-report-2025.pdf`;
  if (!existsSync(pdf)) throw new Error('eval/fixtures/annual-report-2025.pdf is missing: run `pnpm --filter @docsays/api run eval:fixtures`.');

  console.log(`Eval database: ${DATABASE} (rebuilt)`);
  const { appUrl } = await freshDatabase();
  initDb(appUrl);

  const cacheDir = base.modelCacheDir ?? defaultModelCacheDir();
  const embedder = new LocalEmbedder({ cacheDir, allowDownload: base.modelDownload });
  const reranker = new LocalReranker({ cacheDir, allowDownload: base.modelDownload, model: base.answer.rerankerModel });
  const llm = base.ai.groqApiKey && !retrievalOnly ? new GroqLlm(base.ai.groqApiKey) : noLlm;
  const logger = createLogger('silent');
  const config: Config = {
    ...base,
    nodeEnv: 'test',
    port: 0,
    databaseUrl: appUrl,
    migrateOnStart: false,
    logLevel: 'silent',
    chatRateLimit: { max: 10_000, windowSeconds: 60 },
    authRateLimit: { max: 10_000, windowSeconds: 60 },
    upload: { ...base.upload, rateLimit: { max: 10_000, windowSeconds: 3600 } },
    parsing: { ...base.parsing, isolate: false },
    // Scanned pages are not part of this eval; text-layer tables are.
    vision: { enabled: false, maxPagesPerDocument: 0, concurrency: 1, graceSeconds: 0 },
  };
  const server = createApp({ config, logger, models: { embedder, reranker, llm } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new Client(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);

  // Ingestion uses no language model: summaries are not measured and would spend quota.
  const worker = new IngestWorker(
    {
      embedder,
      llm: noLlm,
      parser: inProcessParser,
      logger,
      settings: { fastModel: config.ai.fastModel, visionModel: config.ai.visionModel, visionEnabled: false, visionMaxPages: 0, maxPages: config.upload.maxPages },
    },
    { concurrency: 1, logger },
  );

  const signup = await client.request('POST', '/api/auth/signup', { email: `eval-${randomUUID()}@example.com`, password: `eval-${randomUUID()}` });
  if (signup.status !== 201) throw new Error(`sign-up failed: ${signup.status}`);
  const userId = toUserId(signup.json.user.id);

  // Each chat answers from its own documents: the fixtures all go into one chat, and every
  // question is asked there.
  const library = await client.request('POST', '/api/chats', { title: 'Eval' });
  if (library.status !== 201) throw new Error(`chat creation failed: ${library.status}`);
  const chatId: string = library.json.chat.id;

  console.log('Uploading and indexing the fixtures...');
  const started = Date.now();
  await client.upload('annual-report-2025.pdf', readFileSync(pdf), { chatId });
  const policy = await client.upload('travel-policy.md', readFileSync(`${EVAL_DIR}fixtures/travel-policy-v1.md`), { chatId });
  await client.upload('supplier-onboarding.md', readFileSync(`${EVAL_DIR}fixtures/supplier-onboarding.md`), { chatId });
  await worker.drain();
  // Version 2 replaces version 1: only its passages may be searched from now on.
  await client.upload('travel-policy.md', readFileSync(`${EVAL_DIR}fixtures/travel-policy-v2.md`), { mode: 'new_version', documentId: policy.document.id });
  await worker.drain();
  const docs = (await client.request('GET', '/api/documents')).json.documents as { name: string; current: { versionNumber: number; status: string; chunkCount: number; pageCount: number | null } }[];
  for (const d of docs) console.log(`  ${d.name}: version ${d.current.versionNumber}, ${d.current.status}, ${d.current.chunkCount} passages${d.current.pageCount ? `, ${d.current.pageCount} pages` : ''}`);
  console.log(`  indexed in ${((Date.now() - started) / 1000).toFixed(1)}s`);

  // ---- Pass 1: retrieval and Gate 1.
  console.log('\nPass 1: retrieval scores (no model calls)');
  const retrieval = new Map<string, Retrieval>();
  for (const q of questions) {
    const spelled = await withUser(userId, (db) => correctQuestion(db, { question: q.question, chatId }));
    const vector = await embedQuestion(embedder, spelled.text);
    const rows = await withUser(userId, (db) =>
      searchPassages(db, { question: spelled.corrections.length > 0 ? `${q.question} ${spelled.text}` : q.question, queryVector: vector, chatId }),
    );
    const candidates = await rerank(reranker, spelled.text, rows);
    const top5 = [...new Set(candidates.slice(0, 5).map((c) => c.documentName))];
    retrieval.set(q.id, {
      bestSimilarity: Math.max(-1, ...candidates.map((c) => c.similarity)),
      bestRelevance: candidates[0]?.score ?? 0,
      overview: isOverviewQuestion(q.question),
      foundInTop5: q.document ? top5.includes(q.document) : null,
      evidenceSent: q.evidence?.length
        ? pickContext(candidates, config.answer).some((s) => q.evidence!.some((e) => contains(s.content, e)))
        : null,
    });
  }
  const rec = recommend(questions.map((q) => ({ q, r: retrieval.get(q.id)! })));
  const inForce: Thresholds = { minSimilarity: base.answer.minSimilarity, minRelevance: base.answer.minRelevance };
  console.log(`  recommended Gate 1: similarity >= ${rec.minSimilarity} or relevance >= ${rec.minRelevance} (refuses ${rec.blocked} of ${rec.unanswerable} unanswerable before any model call)`);
  console.log(`  in force:           similarity >= ${inForce.minSimilarity} or relevance >= ${inForce.minRelevance}`);

  const traceArg = process.argv.find((a) => a.startsWith('--trace='));
  if (traceArg) {
    await trace(traceArg.slice('--trace='.length).split(/[,\s]+/).filter(Boolean), questions, { userId, chatId, embedder, reranker, llm, config });
    server.closeAllConnections();
    server.close();
    await closeDb();
    console.log('\nTrace only: no report written.');
    return;
  }

  // ---- Pass 2: answers.
  const outcomes = new Map<string, Outcome>();
  if (!llm.available) {
    console.log(`\nPass 2 skipped: ${retrievalOnly ? '--retrieval-only' : 'no GROQ_API_KEY in .env'}.`);
  } else {
    console.log(`\nPass 2: answers (${config.ai.chatModel}, ${PAUSE_MS / 1000}s between questions for the free quota)`);
    for (const [index, q] of questions.entries()) {
      let message: MessageView | null = null;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        // A clean history each time, so no question is read as a follow-up of the last.
        await withUser(userId, (db) => db.query('DELETE FROM messages WHERE chat_id = $1', [chatId]));
        const asked = await client.request('POST', `/api/chats/${chatId}/messages`, { question: q.question });
        message = asked.status === 200 ? doneMessage(asked.text) : null;
        const busy = message?.status === 'error' && (message.content === MESSAGES.busy || message.content === MESSAGES.failed || message.content === MESSAGES.unreadable);
        if (message && !busy) break;
        const wait = 20_000 * (attempt + 1);
        console.log(`  ${q.id}: ${message?.content ?? `HTTP ${asked.status}`}; waiting ${wait / 1000}s`);
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      const outcome: Outcome =
        message && message.status !== 'error'
          ? score(q, message)
          : { status: 'gave_up', text: message?.content ?? '', citations: [], correct: null, refused: false, why: 'model unavailable' };
      outcomes.set(q.id, outcome);
      const mark = outcome.correct === null ? '?' : outcome.correct ? 'ok ' : 'NO ';
      console.log(`  ${String(index + 1).padStart(2)} ${mark} ${q.id.padEnd(22)} ${outcome.status}${outcome.why ? ` (${outcome.why})` : ''}`);
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    }
  }

  server.closeAllConnections();
  server.close();
  await closeDb();

  // ---- Report.
  const scored = questions.filter((q) => outcomes.get(q.id)?.correct !== null && outcomes.has(q.id));
  const ans = scored.filter(answerable);
  const una = scored.filter((q) => !answerable(q));
  const correctAns = ans.filter((q) => outcomes.get(q.id)!.correct).length;
  const falseRefusals = ans.filter((q) => outcomes.get(q.id)!.refused).length;
  const allCitations = ans.flatMap((q) => outcomes.get(q.id)!.citations);
  const accurateCitations = allCitations.filter((c) => c.accurate).length;
  const withAccurate = ans.filter((q) => outcomes.get(q.id)!.citations.some((c) => c.accurate)).length;
  const correctRefusals = una.filter((q) => outcomes.get(q.id)!.correct).length;
  const gateRefusals = una.filter((q) => outcomes.get(q.id)!.refused && !passesGate(retrieval.get(q.id)!, inForce)).length;
  const gaveUp = questions.filter((q) => outcomes.get(q.id)?.status === 'gave_up').length;
  const retrievalHits = questions.filter((q) => retrieval.get(q.id)!.foundInTop5 === true).length;
  const evidenceHits = questions.filter((q) => retrieval.get(q.id)!.evidenceSent === true).length;
  const withEvidence = questions.filter((q) => retrieval.get(q.id)!.evidenceSent !== null).length;
  const withDocument = questions.filter((q) => q.document).length;

  const byCategory = (['text', 'table', 'version', 'injection', 'unanswerable'] as Category[]).map((cat) => {
    const qs = scored.filter((q) => q.category === cat);
    return `| ${cat} | ${qs.length} | ${qs.filter((q) => outcomes.get(q.id)!.correct).length} | ${pct(qs.filter((q) => outcomes.get(q.id)!.correct).length, qs.length)} |`;
  });

  const f = (n: number) => n.toFixed(3);
  const lines = [
    '# Eval results',
    '',
    `Run ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. ${questions.length} questions over 3 documents (one replaced by a second version).`,
    `Chat model: ${llm.available ? `${config.ai.chatModel} (fallbacks: ${config.ai.chatFallbackModels.join(', ') || 'none'})` : 'none (answer pass skipped)'}. Embedder: ${embedder.id}. Reranker: ${config.answer.rerankerModel}.`,
    `Gate 1 in force: similarity >= ${inForce.minSimilarity} or relevance >= ${inForce.minRelevance}.`,
    '',
    '## Summary',
    '',
    '| Measure | Result |',
    '| --- | --- |',
    `| Answer correctness (answerable questions) | ${correctAns} / ${ans.length} (${pct(correctAns, ans.length)}) |`,
    `| Citation accuracy (citations pointing at the right document and version, quoting the evidence) | ${accurateCitations} / ${allCitations.length} (${pct(accurateCitations, allCitations.length)}) |`,
    `| Answerable questions with at least one accurate citation | ${withAccurate} / ${ans.length} (${pct(withAccurate, ans.length)}) |`,
    `| Correct refusals (unanswerable questions) | ${correctRefusals} / ${una.length} (${pct(correctRefusals, una.length)}); ${gateRefusals} at Gate 1, the rest by the model |`,
    `| False refusals (answerable, but "not found") | ${falseRefusals} / ${ans.length} |`,
    `| Retrieval: expected document in the top 5 passages | ${retrievalHits} / ${withDocument} |`,
    `| Retrieval: a passage with the evidence among those the model reads | ${evidenceHits} / ${withEvidence} |`,
    ...(gaveUp ? [`| Not scored (free model quota or errors) | ${gaveUp} |`] : []),
    '',
    '| Category | Scored | Correct | Rate |',
    '| --- | --- | --- | --- |',
    ...byCategory,
    '',
    '## Gate 1 calibration',
    '',
    `Recommended: **similarity >= ${rec.minSimilarity} or relevance >= ${rec.minRelevance}**. Each floor on its own lets every answerable question through, with a margin of ${SIMILARITY_MARGIN} similarity and ${RELEVANCE_MARGIN} relevance, so either signal can fail on a passage without a real answer being refused. With these floors ${rec.blocked} of ${rec.unanswerable} unanswerable questions are refused before any model is called. Unanswerable questions on the documents' own topics are expected to pass Gate 1; the model's "not found" and the quote check handle them.`,
    '',
    '| Question | Category | Best similarity | Best relevance | Passes (in force) | Passes (recommended) |',
    '| --- | --- | --- | --- | --- | --- |',
    ...[...questions]
      .sort((a, b) => retrieval.get(a.id)!.bestSimilarity - retrieval.get(b.id)!.bestSimilarity)
      .map((q) => {
        const r = retrieval.get(q.id)!;
        return `| ${q.id} | ${q.category} | ${f(r.bestSimilarity)} | ${f(r.bestRelevance)} | ${passesGate(r, inForce) ? 'yes' : 'no'} | ${passesGate(r, rec) ? 'yes' : 'no'} |`;
      }),
    '',
    '## Every question',
    '',
    '| # | Question | Category | Status | Correct | Accurate citations | Note |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...questions.map((q, i) => {
      const o = outcomes.get(q.id);
      if (!o) return `| ${i + 1} | ${q.question} | ${q.category} | not run | | | |`;
      const cites = o.citations.length ? `${o.citations.filter((c) => c.accurate).length} / ${o.citations.length}` : '-';
      return `| ${i + 1} | ${q.question} | ${q.category} | ${o.status} | ${o.correct === null ? '?' : o.correct ? 'yes' : 'no'} | ${cites} | ${o.why} |`;
    }),
    '',
    '## Answers as shown',
    '',
    ...questions.flatMap((q) => {
      const o = outcomes.get(q.id);
      if (!o) return [];
      return [`**${q.id}.** ${q.question}`, '', `> ${o.text || (o.refused ? "I couldn't find this in your documents." : '(nothing shown)')}`, ''];
    }),
  ];
  mkdirSync(`${EVAL_DIR}results`, { recursive: true });
  writeFileSync(`${EVAL_DIR}results/latest.md`, `${lines.join('\n')}\n`);
  writeFileSync(
    `${EVAL_DIR}results/latest.json`,
    `${JSON.stringify({ thresholds: { inForce, recommended: rec }, retrieval: Object.fromEntries(retrieval), outcomes: Object.fromEntries(outcomes) }, null, 2)}\n`,
  );

  console.log('\nSummary');
  console.log(`  answer correctness   ${correctAns}/${ans.length} (${pct(correctAns, ans.length)})`);
  console.log(`  citation accuracy    ${accurateCitations}/${allCitations.length} (${pct(accurateCitations, allCitations.length)})`);
  console.log(`  correct refusals     ${correctRefusals}/${una.length} (${pct(correctRefusals, una.length)})`);
  console.log(`  false refusals       ${falseRefusals}/${ans.length}`);
  console.log(`  retrieval top-5 hit  ${retrievalHits}/${withDocument}`);
  console.log(`  evidence sent        ${evidenceHits}/${withEvidence}`);
  console.log(`\nReport: eval/results/latest.md`);
}

main().catch(async (err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  await closeDb().catch(() => undefined);
  process.exit(1);
});
