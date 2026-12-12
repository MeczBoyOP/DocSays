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
  /** The free model quota is used up for now (Groq said 429 for every model). */
  'MODEL_BUSY',
  /** No answering model is configured (no GROQ_API_KEY). */
  'MODEL_UNAVAILABLE',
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

/** Deleting the account asks for the password again, so an unattended session cannot. */
export const deleteAccountSchema = z.strictObject({
  password: z.string({ error: 'Password is required' }).min(1, 'Password is required').max(PASSWORD_MAX_LENGTH),
});
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;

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
  /** The chat this document was uploaded into; only that chat answers from it. Null for documents from before chats had their own. */
  chatId: string | null;
  /** That chat's title, for the Documents page. */
  chatTitle: string | null;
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

/** GET /api/documents/:id/text?from=<n>: the passages read from the current version, a page at a time. */
export const documentTextQuerySchema = z.object({
  from: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

/** One passage exactly as DocSays stored it: the text answers can quote. */
export interface DocumentPassage {
  /** Its place in the document, from 1. */
  n: number;
  kind: 'text' | 'table';
  section: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  /** Transcribed from a page image by the vision model, not read from the file's text. */
  fromImage: boolean;
  text: string;
}

export interface DocumentTextResponse {
  documentId: string;
  name: string;
  /** The version the passages come from; null while no version is ready yet. */
  version: { id: string; versionNumber: number; fileType: FileType; pageCount: number | null } | null;
  total: number;
  passages: DocumentPassage[];
  /** Pass as ?from= to get the next page; null on the last page. */
  nextFrom: number | null;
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
 * - chatId: the chat the file belongs to; required for a new document. A new version
 *   stays in its document's chat.
 * - auto: if a document with the same name exists, answer NAME_CONFLICT so the user can choose.
 * - new_version: add the file as a new version of `documentId`.
 * - separate: always create a new document.
 */
export const uploadFieldsSchema = z
  .strictObject({
    mode: z.enum(['auto', 'new_version', 'separate']).default('auto'),
    documentId: z.uuid('Invalid document id').optional(),
    chatId: z.uuid('Invalid chat id').optional(),
  })
  .refine((value) => value.mode !== 'new_version' || value.documentId !== undefined, {
    message: 'documentId is required for a new version',
    path: ['documentId'],
  })
  .refine((value) => value.mode === 'new_version' || value.chatId !== undefined, {
    message: 'chatId is required: a document is uploaded into a chat',
    path: ['chatId'],
  });
export type UploadFields = z.infer<typeof uploadFieldsSchema>;

/* ------------------------------------------------------------------ */
/* Chats and answers                                                   */
/* ------------------------------------------------------------------ */

export const QUESTION_MAX_LENGTH = 2000;

export const createChatSchema = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
});
export type CreateChatInput = z.infer<typeof createChatSchema>;

export const askSchema = z.strictObject({
  question: z
    .string({ error: 'Type a question' })
    .trim()
    .min(1, 'Type a question')
    .max(QUESTION_MAX_LENGTH, `Questions can be at most ${QUESTION_MAX_LENGTH} characters`),
});
export type AskInput = z.infer<typeof askSchema>;

/**
 * - verified: every sentence shown has at least one checked quote.
 * - partly_verified: some sentences could not be checked and were removed.
 * - not_found: nothing relevant was found, or nothing could be checked.
 * - error: the answer could not be produced (shown with a reason).
 */
export const ANSWER_STATUSES = ['verified', 'partly_verified', 'not_found', 'error'] as const;
export type AnswerStatus = (typeof ANSWER_STATUSES)[number];

export const NOT_FOUND_ANSWER = "I couldn't find this in your documents.";

export interface CitationView {
  /** The [n] marker used in the answer text. */
  n: number;
  /** Null once the document has been deleted. */
  documentId: string | null;
  documentName: string | null;
  versionId: string | null;
  versionNumber: number | null;
  section: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  /** The exact words from the document. Null once the document has been deleted. */
  quote: string | null;
  /** The document was deleted after this answer: its words are gone. */
  redacted: boolean;
  /** The document has a newer version than the one this answer was based on. */
  outdated: boolean;
}

export interface AnswerSentence {
  /** Null when the sentence was removed because its source document was deleted. */
  text: string | null;
  /** Citation numbers ([n]) supporting this sentence. */
  citations: number[];
  /** Layout: "p" starts a new paragraph, "li" is a bullet point; absent continues the paragraph. */
  block?: 'p' | 'li';
}

export interface MessageView {
  id: string;
  role: 'user' | 'assistant';
  /** The question, or the answer as plain text with [n] markers. */
  content: string;
  /** Assistant messages only. */
  status: AnswerStatus | null;
  sentences: AnswerSentence[];
  citations: CitationView[];
  /** The follow-up question rewritten to stand alone, when it was rewritten. */
  standaloneQuestion: string | null;
  createdAt: string;
}

export interface ChatView {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatListResponse {
  chats: ChatView[];
}

export interface ChatDetailResponse {
  chat: ChatView;
  messages: MessageView[];
}

/** Server-sent events from POST /api/chats/:id/messages, in this order. */
export type AnswerStage = 'rewriting' | 'searching' | 'reading' | 'answering' | 'verifying';
export type AnswerEvent =
  | { type: 'question'; message: MessageView }
  | { type: 'stage'; stage: AnswerStage }
  /** One checked sentence at a time, after verification: nothing unchecked is ever sent. */
  | { type: 'sentence'; sentence: AnswerSentence; citations: CitationView[] }
  | { type: 'done'; message: MessageView }
  | { type: 'error'; error: ApiErrorBody['error'] };
