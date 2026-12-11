import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import {
  documentTextQuerySchema,
  uploadFieldsSchema,
  type DocumentDetailResponse,
  type DocumentListResponse,
  type FileType,
  type UploadResponse,
} from '@docsays/shared';
import { currentUser, requireUser } from '../auth/sessions.js';
import type { Config } from '../config.js';
import { withUser, type UserDb } from '../db/index.js';
import { AppError, errors } from '../errors.js';
import { inFlightLimit } from '../http/in-flight.js';
import { createRateLimiter } from '../http/rate-limit.js';
import { idParam, parse } from '../http/validate.js';
import { detectFileType } from '../ingest/detect.js';
import type { Parser } from '../ingest/parser.js';
import { IngestError } from '../ingest/types.js';
import * as repo from './repo.js';

export interface DocumentsRouterDeps {
  config: Config;
  parser: Parser;
  /** Told when new work is queued, so processing starts at once. */
  onQueued?: () => void;
}

const MIME: Record<FileType, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
};

/** Passages per page of GET /:id/text. */
const TEXT_PAGE_SIZE = 60;

/** The file's own name, cleaned for display: no path, no control characters. */
export function cleanFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/\s+/g, ' ').trim();
  const limited = cleaned.length > 200 ? cleaned.slice(0, 200) : cleaned;
  return limited || 'Untitled';
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as { code?: string; constraint?: string } | null;
  return e?.code === '23505' && e.constraint === constraint;
}

export function createDocumentsRouter({ config, parser, onQueued }: DocumentsRouterDeps): Router {
  const router = Router();
  router.use(requireUser(config));

  const upload = multer({
    storage: multer.memoryStorage(),
    defParamCharset: 'utf8',
    limits: { fileSize: config.upload.maxBytes, files: 1, fields: 4, fieldSize: 200, parts: 6, headerPairs: 50 },
  });
  const receiveFile = (req: Request, res: Response): Promise<void> =>
    new Promise((resolve, reject) => {
      upload.single('file')(req, res, (err: unknown) => {
        if (!err) return resolve();
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') return reject(errors.fileTooLarge(config.upload.maxBytes));
          return reject(errors.validation([{ path: err.field ?? 'file', message: 'Send exactly one file in the "file" field.' }]));
        }
        // Anything else from the multipart reader means the client sent a broken or
        // interrupted body ("Request aborted", "Unexpected end of form"): not our fault.
        reject(new AppError(400, 'VALIDATION_ERROR', 'The upload was interrupted or malformed. Try again.'));
      });
    });

  const perUserUploads = createRateLimiter({
    ...config.upload.rateLimit,
    // Runs after requireUser, so the signed-in user is known.
    keyGenerator: (req) => `user:${currentUser(req.res as Response).userId}`,
  });
  // Each upload is held in memory until it is stored, so a rate limit alone would still let
  // one client hold dozens of 50 MB bodies at the same moment.
  const uploadSlots = inFlightLimit(
    config.upload.concurrentPerUser,
    config.upload.concurrentTotal,
    'Too many uploads at once. Wait for one to finish, then try again.',
  );

  router.get('/', async (_req, res) => {
    const documents = await withUser(currentUser(res).userId, (db) => repo.listDocuments(db));
    const body: DocumentListResponse = { documents };
    res.json(body);
  });

  router.post('/', perUserUploads, uploadSlots, async (req, res) => {
    await receiveFile(req, res);
    const file = req.file;
    if (!file) throw errors.validation([{ path: 'file', message: 'Choose a file to upload.' }]);
    const fields = parse(uploadFieldsSchema, { ...(req.body as Record<string, unknown>) });
    const fileName = cleanFileName(file.originalname);

    const detected = detectFileType(file.buffer, fileName);
    if (!detected.ok) {
      if ('unsupported' in detected) throw errors.unsupportedFile();
      throw errors.unreadableFile(detected.message);
    }
    // Reject encrypted, damaged or oversized PDFs now, while the user is still here
    // (opened in the parsing sandbox: even this first look can be made expensive).
    let pageCount: number | null = null;
    if (detected.type === 'pdf') {
      try {
        pageCount = await parser.pdfPageCount(file.buffer);
      } catch (err) {
        if (err instanceof IngestError) throw errors.unreadableFile(err.message);
        throw err;
      }
      if (pageCount > config.upload.maxPages) {
        throw errors.unreadableFile(`This PDF has ${pageCount} pages; the limit is ${config.upload.maxPages}.`);
      }
    }

    const sha256 = createHash('sha256').update(file.buffer).digest();
    const { userId } = currentUser(res);
    let created: UploadResponse;
    try {
      created = await withUser(userId, async (db) => {
        // The chat the file goes into: the one named, or for a new version its document's.
        const target = await resolveTarget(db, fields.mode, fields.documentId, fields.chatId);
        const duplicate = await db.query<{ name: string }>(
          `SELECT d.name FROM document_versions v JOIN documents d ON d.id = v.document_id
            WHERE v.content_sha256 = $1 AND v.status NOT IN ('failed', 'superseded')
              AND d.chat_id IS NOT DISTINCT FROM $2 LIMIT 1`,
          [sha256, target.chatId],
        );
        if (duplicate.rows[0]) throw errors.duplicate(duplicate.rows[0].name);

        const documentId = target.documentId ?? (await newOrConflict(db, fields.mode, target.chatId!, fileName));
        const next = await db.query<{ n: number }>(
          'SELECT coalesce(max(version_number), 0) + 1 AS n FROM document_versions WHERE document_id = $1',
          [documentId],
        );
        const inserted = await db.query<{ id: string }>(
          `INSERT INTO document_versions (user_id, document_id, version_number, file_name, file_type, byte_size, content_sha256, page_count)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [db.userId, documentId, next.rows[0]!.n, fileName, detected.type, file.size, sha256, pageCount],
        );
        const versionId = inserted.rows[0]!.id;
        await db.query('INSERT INTO version_files (version_id, user_id, bytes) VALUES ($1, $2, $3)', [
          versionId,
          db.userId,
          file.buffer,
        ]);
        await db.query('UPDATE documents SET updated_at = now() WHERE id = $1', [documentId]);
        return {
          document: (await repo.getDocument(db, documentId))!,
          version: (await repo.getVersionView(db, versionId))!,
        };
      });
    } catch (err) {
      // Two identical uploads racing each other: the unique index catches the second.
      if (isUniqueViolation(err, 'document_versions_live_content_key')) throw errors.duplicate(fileName);
      throw err;
    }
    onQueued?.();
    res.status(202).json(created);
  });

  router.get('/:id', async (req, res) => {
    const id = idParam(req, 'id');
    const body = await withUser(currentUser(res).userId, async (db): Promise<DocumentDetailResponse | null> => {
      const document = await repo.getDocument(db, id);
      if (!document) return null;
      return { document, versions: await repo.listVersions(db, id) };
    });
    if (!body) throw errors.notFound();
    res.json(body);
  });

  // A retry re-runs the whole pipeline (vision calls included), so it counts like an upload.
  router.post('/:id/versions/:versionId/retry', perUserUploads, async (req, res) => {
    const id = idParam(req, 'id');
    const versionId = idParam(req, 'versionId');
    let result: Awaited<ReturnType<typeof repo.requeueFailed>>;
    try {
      result = await withUser(currentUser(res).userId, (db) => repo.requeueFailed(db, id, versionId));
    } catch (err) {
      if (isUniqueViolation(err, 'document_versions_live_content_key')) {
        throw errors.conflict('The same file has been uploaded again since; that copy is being used instead.');
      }
      throw err;
    }
    if (result === 'missing') throw errors.notFound();
    if (result === 'not_failed') throw errors.conflict('Only a version that failed can be retried.');
    if (result === 'outdated') throw errors.conflict('A newer version is already in use, so this one cannot be retried.');
    onQueued?.();
    res.status(202).json({ status: 'queued' });
  });

  router.delete('/:id', async (req, res) => {
    const id = idParam(req, 'id');
    // One statement: the document row and, by cascade, every version, stored file, chunk
    // and queued job derived from it.
    const deleted = await withUser(currentUser(res).userId, (db) => db.query('DELETE FROM documents WHERE id = $1', [id]));
    if (deleted.rowCount !== 1) throw errors.notFound();
    res.status(204).end();
  });

  // The text read from the current version, for the reader beside the chat. Only the
  // owner can read it (row-level security), and it is sent as data: the client shows it
  // as plain text, never as markup.
  router.get('/:id/text', async (req, res) => {
    const id = idParam(req, 'id');
    const { from } = parse(documentTextQuerySchema, req.query);
    const body = await withUser(currentUser(res).userId, (db) => repo.readCurrentText(db, id, from, TEXT_PAGE_SIZE));
    if (!body) throw errors.notFound();
    res.json(body);
  });

  router.get('/:id/file', async (req, res) => {
    const id = idParam(req, 'id');
    const file = await withUser(currentUser(res).userId, async (db) => {
      const { rows } = await db.query<{ bytes: Buffer; file_name: string; file_type: FileType }>(
        `SELECT f.bytes, v.file_name, v.file_type
           FROM documents d
           JOIN document_versions v ON v.id = d.current_version_id
           JOIN version_files f ON f.version_id = v.id
          WHERE d.id = $1`,
        [id],
      );
      return rows[0] ?? null;
    });
    if (!file) throw errors.notFound();
    const ascii = file.file_name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader('Content-Type', MIME[file.file_type]);
    res.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.file_name)}`);
    res.setHeader('Content-Length', String(file.bytes.length));
    res.end(file.bytes);
  });

  return router;
}

/**
 * Where an upload goes. A new version goes into its existing document (and so its chat),
 * locked against deletion until the upload is stored. Anything else needs a chat of this
 * user's: another user's chat, like a missing one, is "not found".
 */
async function resolveTarget(
  db: UserDb,
  mode: 'auto' | 'new_version' | 'separate',
  documentId: string | undefined,
  chatId: string | undefined,
): Promise<{ documentId: string | null; chatId: string | null }> {
  if (mode === 'new_version') {
    const { rows } = await db.query<{ id: string; chat_id: string | null }>(
      'SELECT id, chat_id FROM documents WHERE id = $1 FOR UPDATE',
      [documentId],
    );
    if (!rows[0]) throw errors.notFound();
    return { documentId: rows[0].id, chatId: rows[0].chat_id };
  }
  // KEY SHARE: a chat deleted mid-upload waits, then takes this document with it.
  const { rows } = await db.query<{ id: string }>('SELECT id FROM chats WHERE id = $1 FOR KEY SHARE', [chatId]);
  if (!rows[0]) throw errors.notFound();
  return { documentId: null, chatId: rows[0].id };
}

/** A new document in the chat; in auto mode, a same-named document in that chat is a NAME_CONFLICT instead. */
async function newOrConflict(
  db: UserDb,
  mode: 'auto' | 'new_version' | 'separate',
  chatId: string,
  fileName: string,
): Promise<string> {
  if (mode === 'auto') {
    const { rows } = await db.query<{ id: string; name: string; current_number: number | null }>(
      `SELECT d.id, d.name, cv.version_number AS current_number
         FROM documents d LEFT JOIN document_versions cv ON cv.id = d.current_version_id
        WHERE d.chat_id = $2 AND lower(d.name) = lower($1)
        ORDER BY d.updated_at DESC LIMIT 1`,
      [fileName, chatId],
    );
    const existing = rows[0];
    if (existing) {
      throw errors.nameConflict({ documentId: existing.id, name: existing.name, currentVersionNumber: existing.current_number });
    }
  }
  const { rows } = await db.query<{ id: string }>(
    'INSERT INTO documents (user_id, name, chat_id) VALUES ($1, $2, $3) RETURNING id',
    [db.userId, fileName, chatId],
  );
  return rows[0]!.id;
}
