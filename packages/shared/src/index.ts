import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Errors: one shape for every failed API response                     */
/* ------------------------------------------------------------------ */

export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'INVALID_JSON',
  'UNAUTHORIZED',
  'INVALID_CREDENTIALS',
  'FORBIDDEN_ORIGIN',
  'NOT_FOUND',
  'EMAIL_TAKEN',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_FILE',
  'UNREADABLE_FILE',
  'DUPLICATE_DOCUMENT',
  'NAME_CONFLICT',
  'CONFLICT',
  'RATE_LIMITED',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** Field-level problems for VALIDATION_ERROR, the existing document for NAME_CONFLICT. */
    details?: FieldIssue[] | NameConflictDetails;
    requestId: string;
  };
}

export interface FieldIssue {
  path: string;
  message: string;
}

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/** Trimmed, lower-cased, then checked as an email address. */
export const emailSchema = z
  .string({ error: 'Email is required' })
  .trim()
  .toLowerCase()
  .max(254, 'Email is too long')
  .pipe(z.email('Enter a valid email address'));

export const newPasswordSchema = z
  .string({ error: 'Password is required' })
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`);

export const signupInputSchema = z.strictObject({
  email: emailSchema,
  password: newPasswordSchema,
});
export type SignupInput = z.infer<typeof signupInputSchema>;

export const loginInputSchema = z.strictObject({
  email: emailSchema,
  // Login only checks that something was sent; the length policy applies at sign-up.
  password: z.string({ error: 'Password is required' }).min(1, 'Password is required').max(PASSWORD_MAX_LENGTH),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

export interface User {
  id: string;
  email: string;
}

export interface AuthResponse {
  user: User;
}

export interface HealthResponse {
  status: 'ok';
}

/* ------------------------------------------------------------------ */
/* Documents                                                           */
/* ------------------------------------------------------------------ */

export const FILE_TYPES = ['pdf', 'docx', 'txt', 'md'] as const;
export type FileType = (typeof FILE_TYPES)[number];

/**
 * queued -> parsing -> indexing -> ready. `failed` carries a reason and can be retried.
 * `superseded` is an older version replaced by a newer one; its content is deleted.
 */
export const VERSION_STATUSES = ['queued', 'parsing', 'indexing', 'ready', 'failed', 'superseded'] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export interface DocumentVersionView {
  id: string;
  versionNumber: number;
  status: VersionStatus;
  /** Why processing failed, in words a user can act on. Only when status is failed. */
  error: string | null;
  fileName: string;
  fileType: FileType;
  byteSize: number;
  pageCount: number | null;
  pagesDone: number;
  chunkCount: number;
  /** Pages read by the vision model (scans and table-heavy pages). */
  visionPages: number;
  summary: string | null;
  suggestedQuestions: string[];
  createdAt: string;
  readyAt: string | null;
}

export interface DocumentView {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /** The version answers come from. Null until the first version is ready. */
  current: DocumentVersionView | null;
  /** The newest version that is not current yet: still processing, or failed. */
  pending: DocumentVersionView | null;
  /** True while any version of this document is queued or being processed. */
  processing: boolean;
}

export interface DocumentListResponse {
  documents: DocumentView[];
}

export interface DocumentDetailResponse {
  document: DocumentView;
  versions: DocumentVersionView[];
}

export interface UploadResponse {
  document: DocumentView;
  version: DocumentVersionView;
}

/** Sent with NAME_CONFLICT: a document with this name exists; ask what to do. */
export interface NameConflictDetails {
  documentId: string;
  name: string;
  currentVersionNumber: number | null;
}

/**
 * Multipart fields sent with the file.
 * - auto: if a document with the same name exists, answer NAME_CONFLICT so the user can choose.
 * - new_version: add the file as a new version of `documentId`.
 * - separate: always create a new document.
 */
export const uploadFieldsSchema = z
  .strictObject({
    mode: z.enum(['auto', 'new_version', 'separate']).default('auto'),
    documentId: z.uuid('Invalid document id').optional(),
  })
  .refine((value) => value.mode !== 'new_version' || value.documentId !== undefined, {
    message: 'documentId is required for a new version',
    path: ['documentId'],
  });
export type UploadFields = z.infer<typeof uploadFieldsSchema>;
