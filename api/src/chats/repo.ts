/**
 * SQL for chats, messages and citations. Every function takes a UserDb, so it only runs
 * inside withUser() and row-level security scopes it to the user.
 */
import type { AnswerSentence, AnswerStatus, ChatView, CitationView, MessageView } from '@docsays/shared';
import type { UserDb } from '../db/index.js';
import type { VerifiedCitation } from '../answer/verify.js';

const REMOVED_SENTENCE = '[Removed: the document this came from was deleted.]';

interface ChatRow {
  id: string;
  title: string;
  created_at: Date;
  updated_at: Date;
}

const toChatView = (row: ChatRow): ChatView => ({
  id: row.id,
  title: row.title,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

export async function createChat(db: UserDb, title: string): Promise<ChatView> {
  const { rows } = await db.query<ChatRow>(
    'INSERT INTO chats (user_id, title) VALUES ($1, $2) RETURNING id, title, created_at, updated_at',
    [db.userId, title],
  );
  return toChatView(rows[0]!);
}

export async function listChats(db: UserDb): Promise<ChatView[]> {
  const { rows } = await db.query<ChatRow>(
    'SELECT id, title, created_at, updated_at FROM chats ORDER BY updated_at DESC, id LIMIT 200',
  );
  return rows.map(toChatView);
}

export async function getChat(db: UserDb, chatId: string): Promise<ChatView | null> {
  const { rows } = await db.query<ChatRow>('SELECT id, title, created_at, updated_at FROM chats WHERE id = $1', [chatId]);
  return rows[0] ? toChatView(rows[0]) : null;
}

export async function deleteChat(db: UserDb, chatId: string): Promise<boolean> {
  const { rowCount } = await db.query('DELETE FROM chats WHERE id = $1', [chatId]);
  return rowCount === 1;
}

/** Ids from `documentIds` that are not the user's documents. */
export async function unknownDocuments(db: UserDb, documentIds: string[]): Promise<string[]> {
  if (documentIds.length === 0) return [];
  const { rows } = await db.query<{ id: string }>('SELECT id FROM documents WHERE id = ANY ($1::uuid[])', [documentIds]);
  const known = new Set(rows.map((row) => row.id));
  return documentIds.filter((id) => !known.has(id));
}

interface MessageRow {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: AnswerStatus | null;
  sentences: unknown;
  standalone_question: string | null;
  document_ids: string[];
  created_at: Date;
}

interface CitationRow {
  message_id: string;
  n: number;
  document_id: string | null;
  version_id: string | null;
  document_name: string | null;
  version_number: number | null;
  section: string | null;
  page_start: number | null;
  page_end: number | null;
  quote: string | null;
  redacted: boolean;
  outdated: boolean;
}

function readSentences(raw: unknown): AnswerSentence[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((s: { text?: unknown; citations?: unknown }) => ({
    text: typeof s.text === 'string' ? s.text : null,
    citations: Array.isArray(s.citations) ? s.citations.filter((n): n is number => typeof n === 'number') : [],
  }));
}

/** The answer as plain text with [n] markers; removed sentences say why they are gone. */
export function answerText(sentences: AnswerSentence[]): string {
  return sentences
    .map((s) => (s.text === null ? REMOVED_SENTENCE : `${s.text}${s.citations.map((n) => ` [${n}]`).join('')}`))
    .join(' ');
}

function toCitationView(row: CitationRow): CitationView {
  return {
    n: row.n,
    documentId: row.document_id,
    documentName: row.document_name,
    versionId: row.version_id,
    versionNumber: row.version_number,
    section: row.section,
    pageStart: row.page_start,
    pageEnd: row.page_end,
    quote: row.quote,
    redacted: row.redacted,
    outdated: !row.redacted && row.outdated,
  };
}

function toMessageView(row: MessageRow, citations: CitationView[]): MessageView {
  const sentences = readSentences(row.sentences);
  const answered = row.role === 'assistant' && (row.status === 'verified' || row.status === 'partly_verified');
  return {
    id: row.id,
    role: row.role,
    content: answered ? answerText(sentences) : row.content,
    status: row.status,
    sentences,
    citations,
    standaloneQuestion: row.standalone_question,
    documentIds: row.document_ids,
    createdAt: row.created_at.toISOString(),
  };
}

const MESSAGE_COLUMNS = 'id, role, content, status, sentences, standalone_question, document_ids, created_at';

async function citationsFor(db: UserDb, messageIds: string[]): Promise<Map<string, CitationView[]>> {
  const out = new Map<string, CitationView[]>();
  if (messageIds.length === 0) return out;
  // outdated: the cited version is no longer the document's current one.
  const { rows } = await db.query<CitationRow>(
    `SELECT mc.message_id, mc.n, mc.document_id, mc.version_id, mc.document_name, mc.version_number, mc.section,
            mc.page_start, mc.page_end, mc.quote, mc.redacted,
            (mc.version_id IS DISTINCT FROM d.current_version_id) AS outdated
       FROM message_citations mc
       LEFT JOIN documents d ON d.id = mc.document_id
      WHERE mc.message_id = ANY ($1::uuid[])
      ORDER BY mc.message_id, mc.n`,
    [messageIds],
  );
  for (const row of rows) {
    const list = out.get(row.message_id) ?? [];
    list.push(toCitationView(row));
    out.set(row.message_id, list);
  }
  return out;
}

export async function listMessages(db: UserDb, chatId: string): Promise<MessageView[]> {
  const { rows } = await db.query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE chat_id = $1 ORDER BY created_at, id`,
    [chatId],
  );
  const citations = await citationsFor(db, rows.map((row) => row.id));
  return rows.map((row) => toMessageView(row, citations.get(row.id) ?? []));
}

export async function getMessage(db: UserDb, messageId: string): Promise<MessageView | null> {
  const { rows } = await db.query<MessageRow>(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = $1`, [messageId]);
  if (!rows[0]) return null;
  const citations = await citationsFor(db, [messageId]);
  return toMessageView(rows[0], citations.get(messageId) ?? []);
}

/** The last few question/answer pairs before a message, oldest first, for rewriting. */
export async function recentTurns(
  db: UserDb,
  chatId: string,
  beforeMessageId: string,
  limit = 3,
): Promise<{ question: string; answer: string }[]> {
  const messages = (await listMessages(db, chatId)).filter((m) => m.id !== beforeMessageId);
  const turns: { question: string; answer: string }[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!;
    if (message.role !== 'user') continue;
    const reply = messages[i + 1]?.role === 'assistant' ? messages[i + 1]! : null;
    turns.push({ question: message.content, answer: reply ? reply.content.slice(0, 1500) : '' });
  }
  return turns.slice(-limit);
}

export async function insertUserMessage(
  db: UserDb,
  input: { chatId: string; question: string; documentIds: string[] },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO messages (user_id, chat_id, role, content, document_ids) VALUES ($1, $2, 'user', $3, $4::uuid[]) RETURNING id`,
    [db.userId, input.chatId, input.question, input.documentIds],
  );
  // The first question names the chat.
  await db.query(
    `UPDATE chats SET updated_at = now(),
            title = CASE WHEN (SELECT count(*) FROM messages WHERE chat_id = $1) = 1 THEN $2 ELSE title END
      WHERE id = $1`,
    [input.chatId, titleFrom(input.question)],
  );
  return rows[0]!.id;
}

export function titleFrom(question: string): string {
  const oneLine = question.replace(/\s+/g, ' ').trim();
  return oneLine.length <= 80 ? oneLine : `${oneLine.slice(0, 77).trimEnd()}...`;
}

export async function setStandaloneQuestion(db: UserDb, messageId: string, question: string): Promise<void> {
  await db.query('UPDATE messages SET standalone_question = $2 WHERE id = $1', [messageId, question]);
}

export async function insertAssistantMessage(
  db: UserDb,
  input: {
    chatId: string;
    status: AnswerStatus;
    /** Shown for not_found and error. */
    content: string;
    sentences: AnswerSentence[];
    citations: VerifiedCitation[];
    documentIds: string[];
  },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO messages (user_id, chat_id, role, content, status, sentences, document_ids)
     VALUES ($1, $2, 'assistant', $3, $4, $5::jsonb, $6::uuid[]) RETURNING id`,
    [db.userId, input.chatId, input.content, input.status, JSON.stringify(input.sentences), input.documentIds],
  );
  const messageId = rows[0]!.id;
  for (const citation of input.citations) {
    const s = citation.source;
    await db.query(
      `INSERT INTO message_citations
         (message_id, user_id, n, document_id, version_id, document_name, version_number, section, page_start, page_end, quote)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [messageId, db.userId, citation.n, s.documentId, s.versionId, s.documentName, s.versionNumber, s.section, s.pageStart, s.pageEnd, citation.quote],
    );
  }
  await db.query('UPDATE chats SET updated_at = now() WHERE id = $1', [input.chatId]);
  return messageId;
}

/**
 * Of these versions, the ones that are still their document's current version. The
 * document rows are locked (FOR KEY SHARE) until the caller's transaction ends, so a
 * delete waits for the answer to be saved and its trigger then redacts it, and a version
 * switch waits too, after which the saved answer shows as based on an older version.
 */
export async function stillCurrent(db: UserDb, versionIds: string[]): Promise<Set<string>> {
  if (versionIds.length === 0) return new Set();
  const { rows } = await db.query<{ id: string }>(
    'SELECT current_version_id AS id FROM documents WHERE current_version_id = ANY ($1::uuid[]) FOR KEY SHARE',
    [versionIds],
  );
  return new Set(rows.map((row) => row.id));
}
