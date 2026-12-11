/**
 * Processes one uploaded version from bytes to searchable chunks, then switches it in.
 *
 * Long work (parsing, model calls, embedding) happens outside database transactions; each
 * write is its own short withUser() transaction. The old version stays current and keeps
 * answering the whole time. Only the final switch changes what users see, in one
 * transaction (see switchToVersion). If anything fails, the new version is marked failed
 * with a reason, its partial chunks are deleted, and the old version is untouched.
 *
 * Every write first locks the document row (so a delete cannot deadlock with it) and then
 * proves this worker still holds the job's lease (repo.holdJob). A worker whose lease was
 * taken over, or whose document was deleted, stops at its next write or checkpoint, and
 * the abort signal (fired by the worker's heartbeat) cancels a model call in flight.
 */
import type { Embedder } from '../ai/embedder.js';
import { LlmRateLimitedError, type Llm } from '../ai/llm.js';
import { buildExcerpt, summariseDocument } from '../ai/summary.js';
import { transcribePage } from '../ai/vision.js';
import type { ClaimedJob, UserDb } from '../db/index.js';
import { withUser } from '../db/index.js';
import * as repo from '../documents/repo.js';
import type { Logger } from '../logger.js';
import { chunkBlocks, DEFAULT_CHUNK_OPTIONS, embeddingText, type ChunkOptions } from './chunk.js';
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
    maxPages: number;
  };
  chunkOptions?: ChunkOptions;
  /** Aborted when the job's lease is lost (taken over, re-queued, or the document deleted). */
  signal?: AbortSignal;
}

/** Attempts before a version is failed for good, crashes included (a claim counts as one). */
export const MAX_ATTEMPTS = 3;
const EMBED_BATCH = 32;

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
    const parsed = await parse(deps, job, version.fileType, bytes, write, checkpoint);
    const chunks = chunkBlocks(parsed.blocks, deps.chunkOptions ?? DEFAULT_CHUNK_OPTIONS);
    if (chunks.length === 0) {
      throw new IngestError(
        parsed.unreadablePages.length > 0
          ? 'No readable text was found. The file looks like a scan, and scanned pages can only be read with the vision model (set GROQ_API_KEY).'
          : 'No readable text was found in this file.',
      );
    }
    log.info({ blocks: parsed.blocks.length, chunks: chunks.length, ms: Math.round(performance.now() - started) }, 'parsed');

    await write(async (db) => {
      if (!(await repo.updateProgress(db, job.versionId, { status: 'indexing' }))) throw new VersionGone();
    });
    for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
      if (deps.signal?.aborted) throw new VersionGone();
      const batch = chunks.slice(i, i + EMBED_BATCH);
      const vectors = await deps.embedder.embedDocuments(batch.map((chunk) => embeddingText(version.documentName, chunk)));
      await write(async (db) => {
        // Stop writing as soon as the version is deleted or replaced underneath us.
        if (!(await repo.updateProgress(db, job.versionId, {}))) throw new VersionGone();
        await repo.insertChunks(
          db,
          version.documentId,
          job.versionId,
          batch.map((chunk, j) => ({ ...chunk, embedding: vectors[j]! })),
        );
      });
    }

    // Nothing more leaves this machine for a document that was deleted meanwhile.
    await checkpoint();
    let summary: { summary: string; questions: string[] } | null = null;
    try {
      summary = await summariseDocument(
        deps.llm,
        deps.settings.fastModel,
        buildExcerpt(version.documentName, chunks),
        deps.signal,
      );
    } catch (err) {
      if (deps.signal?.aborted) throw new VersionGone();
      log.warn({ err: (err as Error).name }, 'summary skipped');
    }

    const result = await withUser(job.userId, (db) =>
      repo.switchToVersion(db, {
        documentId: version.documentId,
        versionId: job.versionId,
        lease: job.lease,
        chunkCount: chunks.length,
        summary: summary?.summary ?? null,
        questions: summary?.questions ?? [],
      }),
    );
    if (result === 'gone') throw new VersionGone();
    log.info({ result, chunks: chunks.length, visionPages: parsed.visionPages }, 'version processed');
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
  }
}

type Write = <T>(fn: (db: UserDb) => Promise<T>) => Promise<T>;

async function parse(
  deps: PipelineDeps,
  job: ClaimedJob,
  fileType: string,
  bytes: Buffer,
  write: Write,
  checkpoint: () => Promise<void>,
): Promise<ParsedDocument> {
  switch (fileType) {
    case 'pdf':
      return parsePdf(deps, job, bytes, write, checkpoint);
    case 'docx':
      return { blocks: await deps.parser.parseDocx(bytes), pageCount: null, visionPages: 0, unreadablePages: [] };
    case 'md':
    case 'txt': {
      const text = decodeText(bytes);
      if (text === null) throw new IngestError('This text file is not valid UTF-8 text.');
      return {
        blocks: parseMarkdown(text, { plainText: fileType === 'txt' }),
        pageCount: null,
        visionPages: 0,
        unreadablePages: [],
      };
    }
    default:
      throw new IngestError('This file type is not supported.');
  }
}

async function parsePdf(
  deps: PipelineDeps,
  job: ClaimedJob,
  bytes: Buffer,
  write: Write,
  checkpoint: () => Promise<void>,
): Promise<ParsedDocument> {
  const { settings, logger } = deps;
  const pdf = await deps.parser.openPdf(bytes);
  try {
    const { pageCount } = pdf;
    if (pageCount > settings.maxPages) {
      throw new IngestError(`This PDF has ${pageCount} pages; the limit is ${settings.maxPages}.`);
    }
    await write((db) => repo.updateProgress(db, job.versionId, { pageCount }));

    const pages: PdfPageResult[] = [];
    for (let n = 1; n <= pageCount; n += 1) {
      pages.push(await pdf.readPage(n));
      if (n % 10 === 0 || n === pageCount) {
        if (deps.signal?.aborted) throw new VersionGone();
        await write(async (db) => {
          if (!(await repo.updateProgress(db, job.versionId, { pagesDone: n }))) throw new VersionGone();
        });
      }
    }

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
    let visionPages = 0;
    const transcribed = new Set<number>();
    for (const page of budget) {
      // Never send a page image of a document that has been deleted meanwhile.
      await checkpoint();
      try {
        const image = await pdf.renderPage(page.page);
        const markdown = await transcribePage(deps.llm, settings.visionModel, image, deps.signal);
        const blocks = parseMarkdown(markdown, { page: page.page, source: 'vision' });
        if (blocks.length > 0) {
          page.blocks = blocks;
          visionPages += 1;
          transcribed.add(page.page);
        }
      } catch (err) {
        if (deps.signal?.aborted) throw new VersionGone();
        if (err instanceof IngestError) throw err;
        if (err instanceof LlmRateLimitedError) {
          logger.warn({ versionId: job.versionId }, 'vision quota reached; remaining pages use the text layer');
          break;
        }
        logger.warn({ versionId: job.versionId, page: page.page, err: (err as Error).name }, 'vision failed for page');
      }
    }
    if (visionPages > 0) {
      await write((db) => repo.updateProgress(db, job.versionId, { visionPages }));
    }

    // A scanned page that vision did not read is unreadable, even if a stamp or a page
    // number on it gave a few words of text.
    const unreadablePages = pages.filter((p) => p.visionReason === 'scan' && !transcribed.has(p.page)).map((p) => p.page);
    const blocks: Block[] = mergeContinuedTables(pages.flatMap((p) => p.blocks));
    return { blocks, pageCount, visionPages, unreadablePages };
  } finally {
    await pdf.close();
  }
}
