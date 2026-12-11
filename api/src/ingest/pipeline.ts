/**
 * Processes one uploaded version from bytes to searchable chunks, then switches it in.
 *
 * Long work (parsing, model calls, embedding) happens outside database transactions; each
 * write is its own short withUser() transaction. The old version stays current and keeps
 * answering the whole time. Only the final switch changes what users see, in one
 * transaction (see switchToVersion). If anything fails, the new version is marked failed
 * with a reason, its partial chunks are deleted, and the old version is untouched.
 *
 * For speed, the slow steps overlap. The PDF's own text is embedded while page images
 * (scans and table pages) are with the vision model, and the summary is written meanwhile.
 * If page images then change the text, the stored chunks are replaced, and only chunks
 * whose text changed are embedded again. Scanned pages are always waited for; table pages
 * get a short grace once the text is embedded (see visionGraceMs), because the free plan's
 * per-minute token limit can otherwise make ten table pages take minutes.
 *
 * Every write first locks the document row (so a delete cannot deadlock with it) and then
 * proves this worker still holds the job's lease (repo.holdJob). A worker whose lease was
 * taken over, or whose document was deleted, stops at its next write or checkpoint, and
 * the abort signal (fired by the worker's heartbeat) cancels a model call in flight.
 */
import type { Embedder } from '../ai/embedder.js';
import { LlmRateLimitedError, type Llm } from '../ai/llm.js';
import { anchorQuestions, buildExcerpt, summariseDocument, type DocumentSummary } from '../ai/summary.js';
import { transcribePage } from '../ai/vision.js';
import type { ClaimedJob, UserDb } from '../db/index.js';
import { withUser } from '../db/index.js';
import * as repo from '../documents/repo.js';
import type { Logger } from '../logger.js';
import { chunkBlocks, DEFAULT_CHUNK_OPTIONS, embeddingText, type Chunk, type ChunkOptions } from './chunk.js';
import { decodeText } from './detect.js';
import { parseMarkdown } from './markdown.js';
import type { Parser } from './parser.js';
import { mergeContinuedTables, type PdfPageResult } from './pdf.js';
import { IngestError, type Block, type ParsedDocument } from './types.js';

export interface PipelineDeps {
  embedder: Embedder;
  llm: Llm;
  parser: Parser;
  logger: Logger;
  settings: {
    fastModel: string;
    visionModel: string;
    visionEnabled: boolean;
    visionMaxPages: number;
    /** How long to wait for table pages once the text is embedded (default 20 s). */
    visionGraceMs?: number;
    maxPages: number;
  };
  chunkOptions?: ChunkOptions;
  /** Aborted when the job's lease is lost (taken over, re-queued, or the document deleted). */
  signal?: AbortSignal;
}

/** Attempts before a version is failed for good, crashes included (a claim counts as one). */
export const MAX_ATTEMPTS = 3;
/** Chunks embedded (and later stored) per step; deletion is noticed between steps. */
const EMBED_WINDOW = 32;
/** See config.ts vision.graceSeconds. */
const DEFAULT_VISION_GRACE_MS = 20_000;

const GENERIC_FAILURE = 'Something went wrong while processing this file. Try again in a few minutes.';
const CRASH_FAILURE = 'This file could not be processed: reading it stopped the processor more than once.';

export type JobOutcome = 'done' | 'retry';

class VersionGone extends Error {}

export async function processVersion(deps: PipelineDeps, job: ClaimedJob): Promise<JobOutcome> {
  const { logger } = deps;
  const log = logger.child({ versionId: job.versionId, attempt: job.attempts });

  const version = await withUser(job.userId, (db) => repo.loadVersionForJob(db, job.versionId));
  if (!version || !['queued', 'parsing', 'indexing'].includes(version.status)) return 'done';

  /** One short transaction that may write: document lock, then the lease, then `fn`. */
  const write = <T>(fn: (db: UserDb) => Promise<T>): Promise<T> =>
    withUser(job.userId, async (db) => {
      if (!(await repo.lockDocumentShared(db, version.documentId))) throw new VersionGone();
      if (!(await repo.holdJob(db, job.versionId, job.lease))) throw new VersionGone();
      return fn(db);
    });
  /** Stops here if the document was deleted or the lease was lost. */
  const checkpoint = async (): Promise<void> => {
    if (deps.signal?.aborted) throw new VersionGone();
    await write(async (db) => {
      if (!(await repo.updateProgress(db, job.versionId, {}))) throw new VersionGone();
    });
  };
  const fail = async (reason: string): Promise<void> => {
    const result = await withUser(job.userId, (db) =>
      repo.markFailed(db, { documentId: version.documentId, versionId: job.versionId, lease: job.lease, reason }),
    );
    log.info({ result }, 'version failed');
  };

  // A job that keeps killing the process never reaches the catch below; the claim count
  // still rises, so it is stopped here.
  if (job.attempts > MAX_ATTEMPTS) {
    await fail(CRASH_FAILURE);
    return 'done';
  }

  let reading: Reading | null = null;
  try {
    const bytes = await write(async (db) => {
      const stored = await repo.loadFileBytes(db, job.versionId);
      if (!stored) return null;
      if (!(await repo.updateProgress(db, job.versionId, { status: 'parsing', pagesDone: 0, visionPages: 0 }))) return null;
      await repo.deleteChunks(db, job.versionId);
      return stored;
    });
    if (!bytes) throw new VersionGone();

    const started = performance.now();
    const options = deps.chunkOptions ?? DEFAULT_CHUNK_OPTIONS;
    reading = await read(deps, job, version.fileType, bytes, write, checkpoint);

    // Vectors by the exact text embedded, so a chunk that page images left unchanged is not
    // embedded twice.
    const vectors = new Map<string, number[]>();
    const textOf = (chunk: Chunk): string => embeddingText(version.documentName, chunk);
    const store = (batch: Chunk[]): Promise<void> =>
      write(async (db) => {
        // Stop writing as soon as the version is deleted or replaced underneath us.
        if (!(await repo.updateProgress(db, job.versionId, {}))) throw new VersionGone();
        await repo.insertChunks(
          db,
          version.documentId,
          job.versionId,
          batch.map((chunk) => ({ ...chunk, embedding: vectors.get(textOf(chunk))! })),
        );
      });
    /** Embeds every chunk text not embedded yet and, with `save`, stores those chunks. */
    const embed = async (list: Chunk[], save: boolean): Promise<void> => {
      const byText = new Map<string, Chunk[]>();
      for (const chunk of list) {
        const text = textOf(chunk);
        const same = byText.get(text);
        if (same) same.push(chunk);
        else byText.set(text, [chunk]);
      }
      // Shortest first across the whole document, so each batch pads very little.
      const todo = [...byText.keys()].filter((text) => !vectors.has(text)).sort((a, b) => a.length - b.length);
      for (let i = 0; i < todo.length; i += EMBED_WINDOW) {
        if (deps.signal?.aborted) throw new VersionGone();
        const window = todo.slice(i, i + EMBED_WINDOW);
        const out = await deps.embedder.embedDocuments(window);
        window.forEach((text, j) => vectors.set(text, out[j]!));
        // Stops here once the document is deleted or the lease is lost.
        if (save) await store(window.flatMap((text) => byText.get(text)!));
        else await checkpoint();
      }
    };
    /** The model call alone; callers check first that the document still exists. */
    const askForSummary = async (from: Chunk[]): Promise<DocumentSummary | null> => {
      try {
        return await summariseDocument(deps.llm, deps.settings.fastModel, buildExcerpt(version.documentName, from), deps.signal);
      } catch (err) {
        if (deps.signal?.aborted) throw new VersionGone();
        log.warn({ err: (err as Error).name }, 'summary skipped');
        return null;
      }
    };

    // 1. The text the file itself gives is embedded and stored while page images are still
    //    being read. Stored chunks are not searchable until the switch at the end. The
    //    summary is written meanwhile too, unless the text has to come from scans.
    const draft = chunkBlocks(reading.draft, options);
    if (draft.length > 0) await setIndexing(write, job.versionId);
    let earlySummary: Settled<DocumentSummary | null> | null = null;
    if (draft.length > 0 && !reading.needsImagesForText && deps.llm.available) {
      // Nothing more leaves this machine for a document that was deleted meanwhile. The
      // check runs here, not alongside the writes below, so it never holds the job's row.
      await checkpoint();
      earlySummary = settle(askForSummary(draft));
    }
    await embed(draft, true);

    // 2. The final text, with the page images read in time. If they changed it, the stored
    //    chunks are replaced; only chunks whose text changed are embedded again.
    const parsed = await reading.finish();
    const chunks = chunkBlocks(parsed.blocks, options);
    if (chunks.length === 0) {
      throw new IngestError(
        parsed.unreadablePages.length > 0
          ? 'No readable text was found. The file looks like a scan, and scanned pages can only be read with the vision model (set GROQ_API_KEY).'
          : 'No readable text was found in this file.',
      );
    }
    const embeddedBefore = vectors.size;
    const unchanged =
      chunks.length === draft.length && chunks.every((chunk, i) => JSON.stringify(chunk) === JSON.stringify(draft[i]));
    if (!unchanged) {
      if (draft.length === 0) await setIndexing(write, job.versionId);
      await embed(chunks, false);
      await write((db) => repo.deleteChunks(db, job.versionId));
      for (let i = 0; i < chunks.length; i += EMBED_WINDOW) await store(chunks.slice(i, i + EMBED_WINDOW));
    }
    log.info(
      {
        blocks: parsed.blocks.length,
        chunks: chunks.length,
        reembedded: vectors.size - embeddedBefore,
        ms: Math.round(performance.now() - started),
      },
      'parsed and embedded',
    );

    let summary: DocumentSummary | null;
    if (earlySummary) {
      summary = await unwrap(earlySummary);
    } else {
      await checkpoint();
      summary = await askForSummary(chunks);
    }

    const result = await withUser(job.userId, (db) =>
      repo.switchToVersion(db, {
        documentId: version.documentId,
        versionId: job.versionId,
        lease: job.lease,
        chunkCount: chunks.length,
        summary: summary?.summary ?? null,
        // Only questions whose answer is found in the text, with where it is.
        questions: summary ? anchorQuestions(summary.questions, chunks) : [],
      }),
    );
    if (result === 'gone') throw new VersionGone();
    log.info(
      { result, chunks: chunks.length, visionPages: parsed.visionPages, ms: Math.round(performance.now() - started) },
      'version processed',
    );
    return 'done';
  } catch (err) {
    if (err instanceof VersionGone) {
      log.info('version deleted, replaced or taken over during processing');
      return 'done';
    }
    if (err instanceof IngestError) {
      await fail(err.message);
      return 'done';
    }
    // Unexpected: log the error type only (a message can quote file content), retry a few times.
    log.error({ err: (err as Error).name }, 'processing error');
    if (job.attempts < MAX_ATTEMPTS) {
      await write((db) => repo.deleteChunks(db, job.versionId)).catch(() => undefined);
      return 'retry';
    }
    await fail(GENERIC_FAILURE);
    return 'done';
  } finally {
    await reading?.close();
  }
}

type Settled<T> = Promise<{ ok: true; value: T } | { ok: false; error: unknown }>;

/** Runs `promise` alongside other work without an unhandled rejection if that work fails first. */
function settle<T>(promise: Promise<T>): Settled<T> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

async function unwrap<T>(settled: Settled<T>): Promise<T> {
  const result = await settled;
  if (!result.ok) throw result.error;
  return result.value;
}

async function setIndexing(write: Write, versionId: string): Promise<void> {
  await write(async (db) => {
    if (!(await repo.updateProgress(db, versionId, { status: 'indexing' }))) throw new VersionGone();
  });
}

/**
 * A file being read. `draft` is the text the file itself gives, available at once. Page
 * images (scans and table pages) may still be on their way to the vision model; `finish`
 * waits for them as the settings allow and returns the final text.
 */
interface Reading {
  draft: Block[];
  /** True when some pages have no text of their own, so the draft lacks part of the document. */
  needsImagesForText: boolean;
  finish(): Promise<ParsedDocument>;
  /** Stops any page image still being read and releases the file. Safe to call twice. */
  close(): Promise<void>;
}

type Write = <T>(fn: (db: UserDb) => Promise<T>) => Promise<T>;

async function read(
  deps: PipelineDeps,
  job: ClaimedJob,
  fileType: string,
  bytes: Buffer,
  write: Write,
  checkpoint: () => Promise<void>,
): Promise<Reading> {
  const ready = (parsed: ParsedDocument): Reading => ({
    draft: parsed.blocks,
    needsImagesForText: false,
    finish: () => Promise.resolve(parsed),
    close: () => Promise.resolve(),
  });
  switch (fileType) {
    case 'pdf':
      return readPdf(deps, job, bytes, write, checkpoint);
    case 'docx':
      return ready({ blocks: await deps.parser.parseDocx(bytes), pageCount: null, visionPages: 0, unreadablePages: [] });
    case 'md':
    case 'txt': {
      const text = decodeText(bytes);
      if (text === null) throw new IngestError('This text file is not valid UTF-8 text.');
      return ready({
        blocks: parseMarkdown(text, { plainText: fileType === 'txt' }),
        pageCount: null,
        visionPages: 0,
        unreadablePages: [],
      });
    }
    default:
      throw new IngestError('This file type is not supported.');
  }
}

async function readPdf(
  deps: PipelineDeps,
  job: ClaimedJob,
  bytes: Buffer,
  write: Write,
  checkpoint: () => Promise<void>,
): Promise<Reading> {
  const { settings, logger } = deps;
  const pdf = await deps.parser.openPdf(bytes);
  let closed = false;
  const closePdf = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await pdf.close();
  };

  let pages: PdfPageResult[];
  try {
    const { pageCount } = pdf;
    if (pageCount > settings.maxPages) {
      throw new IngestError(`This PDF has ${pageCount} pages; the limit is ${settings.maxPages}.`);
    }
    await write((db) => repo.updateProgress(db, job.versionId, { pageCount }));
    pages = [];
    for (let n = 1; n <= pageCount; n += 1) {
      pages.push(await pdf.readPage(n));
      if (n % 10 === 0 || n === pageCount) {
        if (deps.signal?.aborted) throw new VersionGone();
        await write(async (db) => {
          if (!(await repo.updateProgress(db, job.versionId, { pagesDone: n }))) throw new VersionGone();
        });
      }
    }
  } catch (err) {
    await closePdf();
    throw err;
  }
  const pageCount = pages.length;

  // Scans first (they have nothing else), then table-heavy pages, within the budget.
  const candidates = [
    ...pages.filter((p) => p.visionReason === 'scan'),
    ...pages.filter((p) => p.visionReason === 'tables'),
  ];
  const useVision = settings.visionEnabled && deps.llm.available;
  const budget = useVision ? candidates.slice(0, settings.visionMaxPages) : [];
  if (candidates.length > budget.length) {
    logger.info({ versionId: job.versionId, candidates: candidates.length, sent: budget.length }, 'vision budget applied');
  }
  const scans = budget.filter((p) => p.visionReason === 'scan').length;

  // The draft is taken before any page image replaces a page's text. Merging continued
  // tables changes the blocks it is given, so the draft works on its own copy.
  const draft = mergeContinuedTables(structuredClone(pages.flatMap((p) => p.blocks)));

  // `stopTables` ends the wait for table pages (their own text stays); `stopAll` ends
  // everything, when processing stops for any reason.
  const stopTables = new AbortController();
  const stopAll = new AbortController();
  let scansRead!: () => void;
  const scansDone = new Promise<void>((resolve) => {
    scansRead = resolve;
  });
  const transcribed = new Set<number>();
  let visionPages = 0;

  const readImages = async (): Promise<void> => {
    try {
      for (const [index, page] of budget.entries()) {
        if (index === scans) scansRead();
        const isTable = page.visionReason === 'tables';
        if (stopAll.signal.aborted || (isTable && stopTables.signal.aborted)) break;
        // Never send a page image of a document that has been deleted meanwhile.
        await checkpoint();
        try {
          const image = await pdf.renderPage(page.page);
          const signals = [stopAll.signal, ...(deps.signal ? [deps.signal] : []), ...(isTable ? [stopTables.signal] : [])];
          const markdown = await transcribePage(deps.llm, settings.visionModel, image, AbortSignal.any(signals));
          const blocks = parseMarkdown(markdown, { page: page.page, source: 'vision' });
          if (blocks.length > 0) {
            page.blocks = blocks;
            visionPages += 1;
            transcribed.add(page.page);
          }
        } catch (err) {
          if (deps.signal?.aborted) throw new VersionGone();
          if (stopAll.signal.aborted || (isTable && stopTables.signal.aborted)) break;
          if (err instanceof IngestError) throw err;
          if (err instanceof LlmRateLimitedError) {
            logger.warn({ versionId: job.versionId }, 'vision quota reached; remaining pages use the text layer');
            break;
          }
          logger.warn({ versionId: job.versionId, page: page.page, err: (err as Error).name }, 'vision failed for page');
        }
      }
    } finally {
      scansRead();
    }
  };
  const images = readImages();
  images.catch(() => undefined); // awaited in finish(); this only stops an early failure going unhandled

  return {
    draft,
    needsImagesForText: scans > 0,
    async finish() {
      // Scanned pages have no other text: always wait for them. Table pages get a short grace
      // after the text is embedded; those not read by then keep the PDF's own text.
      await scansDone;
      const graceMs = settings.visionGraceMs ?? DEFAULT_VISION_GRACE_MS;
      let timer: NodeJS.Timeout | undefined;
      const graceOver = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), graceMs);
      });
      let outcome: 'done' | 'late';
      try {
        outcome = await Promise.race([images.then(() => 'done' as const), graceOver]);
      } finally {
        clearTimeout(timer);
      }
      if (outcome === 'late') {
        stopTables.abort();
        logger.info({ versionId: job.versionId, sent: budget.length, read: visionPages }, 'vision grace over; other table pages use the text layer');
      }
      await images;
      await closePdf();
      if (visionPages > 0) {
        await write((db) => repo.updateProgress(db, job.versionId, { visionPages }));
      }
      // A scanned page that vision did not read is unreadable, even if a stamp or a page
      // number on it gave a few words of text.
      const unreadablePages = pages.filter((p) => p.visionReason === 'scan' && !transcribed.has(p.page)).map((p) => p.page);
      const blocks: Block[] = mergeContinuedTables(pages.flatMap((p) => p.blocks));
      return { blocks, pageCount, visionPages, unreadablePages };
    },
    async close() {
      stopAll.abort();
      await images.catch(() => undefined);
      await closePdf();
    },
  };
}
