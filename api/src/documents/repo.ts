/**
 * SQL for documents and versions. Every function takes a UserDb, so it only ever runs
 * inside withUser() and row-level security scopes it to that user.
 */
import type { DocumentTextResponse, DocumentVersionView, DocumentView, FileType, VersionStatus } from '@docsays/shared';
import type { SuggestedQuestion } from '../ai/summary.js';
import type { UserDb } from '../db/index.js';

const VERSION_COLUMNS = `v.id, v.version_number, v.status, v.error, v.file_name, v.file_type, v.byte_size,
  v.page_count, v.pages_done, v.chunk_count, v.vision_pages, v.summary, v.suggested_questions,
  v.created_at, v.ready_at`;

interface VersionRow {
  id: string;
  version_number: number;
  status: VersionStatus;
  error: string | null;
  file_name: string;
  file_type: FileType;
  byte_size: number | string;
  page_count: number | null;
  pages_done: number;
  chunk_count: number;
  vision_pages: number;
  summary: string | null;
  suggested_questions: unknown;
  created_at: string | Date;
  ready_at: string | Date | null;
}

const iso = (value: string | Date): string => new Date(value).toISOString();

export function toVersionView(row: VersionRow): DocumentVersionView {
  return {
    id: row.id,
    versionNumber: row.version_number,
    status: row.status,
    error: row.status === 'failed' ? row.error : null,
    fileName: row.file_name,
    fileType: row.file_type,
    byteSize: Number(row.byte_size),
    pageCount: row.page_count,
    pagesDone: row.pages_done,
    chunkCount: row.chunk_count,
    visionPages: row.vision_pages,
    summary: row.summary,
    // Stored with their evidence ({question, evidence}); versions read before that, as text.
    suggestedQuestions: Array.isArray(row.suggested_questions)
      ? row.suggested_questions.flatMap((q: unknown) =>
          typeof q === 'string'
            ? [q]
            : q && typeof q === 'object' && typeof (q as { question?: unknown }).question === 'string'
              ? [(q as { question: string }).question]
              : [],
        )
      : [],
    createdAt: iso(row.created_at),
    readyAt: row.ready_at ? iso(row.ready_at) : null,
  };
}

const DOCUMENT_SELECT = `
  SELECT d.id, d.name, d.chat_id, (SELECT ch.title FROM chats ch WHERE ch.id = d.chat_id) AS chat_title,
    d.created_at, d.updated_at,
    (SELECT row_to_json(c) FROM (
       SELECT ${VERSION_COLUMNS} FROM document_versions v WHERE v.id = d.current_version_id
     ) c) AS current,
    (SELECT row_to_json(p) FROM (
       SELECT ${VERSION_COLUMNS} FROM document_versions v
        WHERE v.document_id = d.id
          AND v.status IN ('queued', 'parsing', 'indexing', 'failed')
          AND v.version_number > coalesce(
                (SELECT cv.version_number FROM document_versions cv WHERE cv.id = d.current_version_id), 0)
        ORDER BY v.version_number DESC LIMIT 1
     ) p) AS pending,
    EXISTS (SELECT 1 FROM document_versions v
             WHERE v.document_id = d.id AND v.status IN ('queued', 'parsing', 'indexing')) AS processing
  FROM documents d`;

interface DocumentRow {
  id: string;
  name: string;
  chat_id: string | null;
  chat_title: string | null;
  created_at: Date;
  updated_at: Date;
  current: VersionRow | null;
  pending: VersionRow | null;
  processing: boolean;
}

function toDocumentView(row: DocumentRow): DocumentView {
  return {
    id: row.id,
    name: row.name,
    chatId: row.chat_id,
    chatTitle: row.chat_title,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    current: row.current ? toVersionView(row.current) : null,
    pending: row.pending ? toVersionView(row.pending) : null,
    processing: row.processing,
  };
}

export async function listDocuments(db: UserDb): Promise<DocumentView[]> {
  const { rows } = await db.query<DocumentRow>(`${DOCUMENT_SELECT} ORDER BY d.updated_at DESC, d.id`);
  return rows.map(toDocumentView);
}

export async function getDocument(db: UserDb, documentId: string): Promise<DocumentView | null> {
  const { rows } = await db.query<DocumentRow>(`${DOCUMENT_SELECT} WHERE d.id = $1`, [documentId]);
  return rows[0] ? toDocumentView(rows[0]) : null;
}

export async function listVersions(db: UserDb, documentId: string): Promise<DocumentVersionView[]> {
  const { rows } = await db.query<VersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM document_versions v WHERE v.document_id = $1 ORDER BY v.version_number DESC`,
    [documentId],
  );
  return rows.map(toVersionView);
}

export async function getVersionView(db: UserDb, versionId: string): Promise<DocumentVersionView | null> {
  const { rows } = await db.query<VersionRow>(`SELECT ${VERSION_COLUMNS} FROM document_versions v WHERE v.id = $1`, [
    versionId,
  ]);
  return rows[0] ? toVersionView(rows[0]) : null;
}

/**
 * A page of the passages of a document's current version, in reading order. Null when the
 * document does not exist for this user. Superseded versions have no chunks left, so only
 * the current version can be read.
 */
export async function readCurrentText(
  db: UserDb,
  documentId: string,
  from: number,
  limit: number,
): Promise<DocumentTextResponse | null> {
  const doc = await db.query<{
    name: string;
    version_id: string | null;
    version_number: number | null;
    file_type: FileType | null;
    page_count: number | null;
    total: number;
  }>(
    `SELECT d.name, v.id AS version_id, v.version_number, v.file_type, v.page_count,
            (SELECT count(*)::int FROM chunks c WHERE c.version_id = v.id) AS total
       FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id
      WHERE d.id = $1`,
    [documentId],
  );
  const row = doc.rows[0];
  if (!row) return null;
  if (!row.version_id) {
    return { documentId, name: row.name, version: null, total: 0, passages: [], nextFrom: null };
  }
  const { rows } = await db.query<{
    ordinal: number;
    kind: 'text' | 'table';
    source: 'file' | 'vision';
    section: string | null;
    page_start: number | null;
    page_end: number | null;
    content: string;
  }>(
    `SELECT ordinal, kind, source, section, page_start, page_end, content
       FROM chunks WHERE version_id = $1 ORDER BY ordinal OFFSET $2 LIMIT $3`,
    [row.version_id, from, limit],
  );
  const next = from + rows.length;
  return {
    documentId,
    name: row.name,
    version: {
      id: row.version_id,
      versionNumber: row.version_number!,
      fileType: row.file_type!,
      pageCount: row.page_count,
    },
    total: row.total,
    passages: rows.map((c, i) => ({
      n: from + i + 1,
      kind: c.kind,
      section: c.section,
      pageStart: c.page_start,
      pageEnd: c.page_end,
      fromImage: c.source === 'vision',
      text: c.content,
    })),
    nextFrom: next < row.total ? next : null,
  };
}

/* ------------------------------------------------------------------ */
/* Pipeline steps                                                      */
/* ------------------------------------------------------------------ */

export interface VersionForJob {
  id: string;
  documentId: string;
  documentName: string;
  versionNumber: number;
  status: VersionStatus;
  fileType: FileType;
}

export async function loadVersionForJob(db: UserDb, versionId: string): Promise<VersionForJob | null> {
  const { rows } = await db.query<{
    id: string;
    document_id: string;
    name: string;
    version_number: number;
    status: VersionStatus;
    file_type: FileType;
  }>(
    `SELECT v.id, v.document_id, d.name, v.version_number, v.status, v.file_type
       FROM document_versions v JOIN documents d ON d.id = v.document_id
      WHERE v.id = $1`,
    [versionId],
  );
  const row = rows[0];
  return row
    ? {
        id: row.id,
        documentId: row.document_id,
        documentName: row.name,
        versionNumber: row.version_number,
        status: row.status,
        fileType: row.file_type,
      }
    : null;
}

export async function loadFileBytes(db: UserDb, versionId: string): Promise<Buffer | null> {
  const { rows } = await db.query<{ bytes: Buffer }>('SELECT bytes FROM version_files WHERE version_id = $1', [versionId]);
  return rows[0]?.bytes ?? null;
}

/** Updates progress fields of a version that is still being processed. False if it is gone. */
export async function updateProgress(
  db: UserDb,
  versionId: string,
  fields: { status?: 'parsing' | 'indexing'; pageCount?: number; pagesDone?: number; visionPages?: number },
): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE document_versions
        SET status = coalesce($2, status),
            page_count = coalesce($3, page_count),
            pages_done = coalesce($4, pages_done),
            vision_pages = coalesce($5, vision_pages),
            error = NULL
      WHERE id = $1 AND status IN ('queued', 'parsing', 'indexing')`,
    [versionId, fields.status ?? null, fields.pageCount ?? null, fields.pagesDone ?? null, fields.visionPages ?? null],
  );
  return rowCount === 1;
}

export async function deleteChunks(db: UserDb, versionId: string): Promise<void> {
  await db.query('DELETE FROM chunks WHERE version_id = $1', [versionId]);
}

export interface ChunkRow {
  ordinal: number;
  kind: 'text' | 'table';
  source: 'file' | 'vision';
  section: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  embedding: number[];
}

export function vectorLiteral(values: number[]): string {
  return `[${values.map((v) => (Number.isFinite(v) ? v : 0)).join(',')}]`;
}

export async function insertChunks(db: UserDb, documentId: string, versionId: string, chunks: ChunkRow[]): Promise<void> {
  if (chunks.length === 0) return;
  await db.query(
    `INSERT INTO chunks (user_id, document_id, version_id, ordinal, kind, source, section, page_start, page_end, content, embedding)
     SELECT $1, $2, $3, c.ordinal, c.kind, c.source, c.section, c.page_start, c.page_end, c.content, c.embedding::vector
       FROM unnest($4::int[], $5::text[], $6::text[], $7::text[], $8::int[], $9::int[], $10::text[], $11::text[])
         AS c(ordinal, kind, source, section, page_start, page_end, content, embedding)`,
    [
      db.userId,
      documentId,
      versionId,
      chunks.map((c) => c.ordinal),
      chunks.map((c) => c.kind),
      chunks.map((c) => c.source),
      chunks.map((c) => c.section),
      chunks.map((c) => c.pageStart),
      chunks.map((c) => c.pageEnd),
      chunks.map((c) => c.content),
      chunks.map((c) => vectorLiteral(c.embedding)),
    ],
  );
}

/** First chunks of a version, in order: the input for its summary. */
export async function leadingChunks(db: UserDb, versionId: string, limit: number): Promise<{ section: string | null; content: string }[]> {
  const { rows } = await db.query<{ section: string | null; content: string }>(
    'SELECT section, content FROM chunks WHERE version_id = $1 ORDER BY ordinal LIMIT $2',
    [versionId, limit],
  );
  return rows;
}

/*
 * Lock order, everywhere: the documents row first, then the job (ingest_hold), then
 * versions and chunks. DELETE FROM documents takes the document row first and cascades
 * down, so following the same order means a delete and a pipeline write can wait for each
 * other but never deadlock.
 */

/**
 * Locks a document row against deletion for the rest of the transaction (KEY SHARE: it
 * does not block other writers, only a delete). False if the document is gone.
 */
export async function lockDocumentShared(db: UserDb, documentId: string): Promise<boolean> {
  const { rowCount } = await db.query('SELECT 1 FROM documents WHERE id = $1 FOR KEY SHARE', [documentId]);
  return rowCount === 1;
}

/**
 * True if the caller still holds the job's lease; the job row then stays locked until the
 * transaction ends, so no other worker can take the job over mid-write.
 */
export async function holdJob(db: UserDb, versionId: string, lease: string): Promise<boolean> {
  const { rows } = await db.query<{ held: boolean }>('SELECT ingest_hold($1, $2) AS held', [versionId, lease]);
  return rows[0]?.held === true;
}

export type SwitchResult = 'current' | 'superseded' | 'gone';

/**
 * The atomic version switch (CLAUDE.md invariant 4), in the caller's single transaction:
 * lock the document; if this version is newer than the current one, make it current,
 * mark the old one superseded and delete the old one's chunks and stored file. If a newer
 * version became current while this one was processing, this one is superseded instead.
 * Readers see either the old version or the new one, never both and never neither.
 */
export async function switchToVersion(
  db: UserDb,
  input: {
    documentId: string;
    versionId: string;
    lease: string;
    chunkCount: number;
    summary: string | null;
    questions: SuggestedQuestion[];
  },
): Promise<SwitchResult> {
  const row = await lockDocument(db, input.documentId);
  if (!row) return 'gone';
  // A worker whose lease was taken over must not switch anything in.
  if (!(await holdJob(db, input.versionId, input.lease))) return 'gone';
  const mine = await db.query<{ version_number: number }>(
    `SELECT version_number FROM document_versions WHERE id = $1 AND status = 'indexing' FOR UPDATE`,
    [input.versionId],
  );
  const number = mine.rows[0]?.version_number;
  if (number === undefined) return 'gone';
  // Never make a version current unless every chunk it claims is really there.
  const stored = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM chunks WHERE version_id = $1', [
    input.versionId,
  ]);
  if (stored.rows[0]!.n !== input.chunkCount || input.chunkCount === 0) {
    throw new Error(`Chunk count mismatch at switch (${stored.rows[0]!.n} stored, ${input.chunkCount} expected).`);
  }

  if (row.current_number !== null && row.current_number > number) {
    await retireVersion(db, input.versionId);
    return 'superseded';
  }
  if (row.current_version_id) await retireVersion(db, row.current_version_id);
  // Older versions that failed can no longer become current: drop their files too.
  const stale = await db.query<{ id: string }>(
    `SELECT id FROM document_versions WHERE document_id = $1 AND version_number < $2 AND status = 'failed'`,
    [input.documentId, number],
  );
  for (const old of stale.rows) await retireVersion(db, old.id);
  await db.query(
    `UPDATE document_versions
        SET status = 'ready', ready_at = now(), error = NULL, chunk_count = $2,
            summary = $3, suggested_questions = $4::jsonb
      WHERE id = $1`,
    [input.versionId, input.chunkCount, input.summary, JSON.stringify(input.questions)],
  );
  await db.query('UPDATE documents SET current_version_id = $2, updated_at = now() WHERE id = $1', [
    input.documentId,
    input.versionId,
  ]);
  await indexTerms(db, input.versionId);
  return 'current';
}

/**
 * The distinct words (4 to 40 letters) of a version's passages, for correcting misspelt
 * questions towards words the user's documents contain. Same rule as migration 0006.
 */
async function indexTerms(db: UserDb, versionId: string): Promise<void> {
  await db.query(
    `INSERT INTO version_terms (version_id, user_id, document_id, term)
     SELECT DISTINCT c.version_id, c.user_id, c.document_id, w.term
       FROM chunks c
      CROSS JOIN LATERAL regexp_split_to_table(lower(c.content), '[^[:alpha:]]+') AS w(term)
      WHERE c.version_id = $1 AND char_length(w.term) BETWEEN 4 AND 40
     ON CONFLICT DO NOTHING`,
    [versionId],
  );
}

/** A replaced version keeps its row (old answers can say "based on version 2"), nothing else. */
async function retireVersion(db: UserDb, versionId: string): Promise<void> {
  await db.query('DELETE FROM version_terms WHERE version_id = $1', [versionId]);
  await db.query('DELETE FROM chunks WHERE version_id = $1', [versionId]);
  await db.query('DELETE FROM version_files WHERE version_id = $1', [versionId]);
  await db.query(
    `UPDATE document_versions SET status = 'superseded', chunk_count = 0, summary = NULL,
            suggested_questions = '[]'::jsonb WHERE id = $1`,
    [versionId],
  );
}

/** Locks the document row for writing and returns its current version, or null if it is gone. */
async function lockDocument(
  db: UserDb,
  documentId: string,
): Promise<{ current_version_id: string | null; current_number: number | null } | null> {
  const { rows } = await db.query<{ current_version_id: string | null; current_number: number | null }>(
    `SELECT d.current_version_id, cv.version_number AS current_number
       FROM documents d LEFT JOIN document_versions cv ON cv.id = d.current_version_id
      WHERE d.id = $1
      FOR UPDATE OF d`,
    [documentId],
  );
  return rows[0] ?? null;
}

/**
 * Ingestion failed: record why, and remove anything half-built. The current version is
 * untouched. A version older than the current one can never become current, so instead of
 * keeping its file for a retry it is retired like any replaced version.
 */
export async function markFailed(
  db: UserDb,
  input: { documentId: string; versionId: string; lease: string; reason: string },
): Promise<'failed' | 'superseded' | 'gone'> {
  const doc = await lockDocument(db, input.documentId);
  if (!doc) return 'gone';
  if (!(await holdJob(db, input.versionId, input.lease))) return 'gone';
  const { rows } = await db.query<{ version_number: number }>(
    `SELECT version_number FROM document_versions
      WHERE id = $1 AND status IN ('queued', 'parsing', 'indexing') FOR UPDATE`,
    [input.versionId],
  );
  const number = rows[0]?.version_number;
  if (number === undefined) return 'gone';
  if (doc.current_number !== null && doc.current_number > number) {
    await retireVersion(db, input.versionId);
    return 'superseded';
  }
  await db.query('DELETE FROM chunks WHERE version_id = $1', [input.versionId]);
  await db.query(`UPDATE document_versions SET status = 'failed', error = $2, chunk_count = 0 WHERE id = $1`, [
    input.versionId,
    input.reason,
  ]);
  return 'failed';
}

/**
 * Puts a failed version back in the queue (the database trigger enqueues it). Runs under
 * the document lock, so it cannot interleave with a switch that retires this version.
 */
export async function requeueFailed(
  db: UserDb,
  documentId: string,
  versionId: string,
): Promise<'queued' | 'not_failed' | 'outdated' | 'missing'> {
  const doc = await lockDocument(db, documentId);
  if (!doc) return 'missing';
  const { rows } = await db.query<{ status: VersionStatus; version_number: number; has_file: boolean }>(
    `SELECT v.status, v.version_number,
            EXISTS (SELECT 1 FROM version_files f WHERE f.version_id = v.id) AS has_file
       FROM document_versions v WHERE v.id = $1 AND v.document_id = $2
       FOR UPDATE OF v`,
    [versionId, documentId],
  );
  const row = rows[0];
  if (!row) return 'missing';
  if (row.status !== 'failed' || !row.has_file) return 'not_failed';
  if (doc.current_number !== null && doc.current_number > row.version_number) return 'outdated';
  await db.query(
    `UPDATE document_versions SET status = 'queued', error = NULL, pages_done = 0, vision_pages = 0
      WHERE id = $1 AND status = 'failed'`,
    [versionId],
  );
  return 'queued';
}
