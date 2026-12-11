/**
 * Hybrid retrieval over the current, ready version of each document only.
 *
 * 1. Vector search (pgvector HNSW, cosine) finds passages that mean the same thing.
 * 2. Full-text search (PostgreSQL tsvector) finds passages with the same words, which
 *    vectors miss for names, codes and exact figures.
 * 3. Reciprocal rank fusion merges the two lists by rank, not by their incomparable scores.
 * 4. A cross-encoder reranks the fused top passages by reading question and passage
 *    together. Gate 1 passes when either its score (0..1) or the embedding similarity
 *    clears its threshold: on long, dense passages the cross-encoder can score real
 *    answers near zero (DECISIONS D40).
 *
 * Chunks are reached only through documents.current_version_id, so a superseded or
 * still-processing version can never be retrieved (CLAUDE.md invariant 4), and only inside
 * withUser, so only the asking user's documents (invariant 1).
 */
import type { Embedder } from '../ai/embedder.js';
import type { Reranker } from '../ai/reranker.js';
import { vectorLiteral } from '../documents/repo.js';
import type { UserDb } from '../db/index.js';

export interface Candidate {
  chunkId: string;
  documentId: string;
  documentName: string;
  versionId: string;
  versionNumber: number;
  section: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  kind: 'text' | 'table';
  content: string;
  /** Position of the chunk in its document (0 = the opening). */
  ordinal: number;
  /** Cosine similarity of the question and the passage embeddings, -1..1. */
  similarity: number;
  /** Reranker score, 0..1. */
  score: number;
}

const POOL = 30;
const FUSED = 20;
const RRF_K = 60;

/** Reciprocal rank fusion of ranked id lists. */
export function fuseRanks(lists: string[][], k = RRF_K): string[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1)));
  }
  return [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => id);
}

type Row = Omit<Candidate, 'score'>;

/** Candidate passages from both searches, fused. Runs inside the caller's withUser. */
export async function searchPassages(
  db: UserDb,
  input: { question: string; queryVector: number[]; documentIds: string[] | null },
): Promise<Row[]> {
  const scope = input.documentIds && input.documentIds.length > 0 ? input.documentIds : null;
  // Row-level security and the current-version join filter the HNSW results after the
  // index scan; let pgvector keep scanning until it has enough rows that pass.
  await db.query('SET LOCAL hnsw.ef_search = 100');
  await db.query("SET LOCAL hnsw.iterative_scan = 'relaxed_order'");

  const vector = await db.query<{ id: string }>(
    `SELECT id FROM (
       SELECT c.id, c.embedding <=> $1::vector AS distance
         FROM chunks c
        WHERE EXISTS (SELECT 1 FROM documents d WHERE d.current_version_id = c.version_id)
          AND ($2::uuid[] IS NULL OR c.document_id = ANY ($2::uuid[]))
        ORDER BY c.embedding <=> $1::vector
        LIMIT ${POOL}) AS nearest
      ORDER BY distance, id`,
    [vectorLiteral(input.queryVector), scope],
  );

  // Any of the question's words may match (OR), ranked by how well they cover it.
  const text = await db.query<{ id: string }>(
    `WITH q AS (
       SELECT nullif(replace(plainto_tsquery('english', $1)::text, ' & ', ' | '), '')::tsquery AS query)
     SELECT c.id
       FROM chunks c, q
      WHERE q.query IS NOT NULL AND c.tsv @@ q.query
        AND EXISTS (SELECT 1 FROM documents d WHERE d.current_version_id = c.version_id)
        AND ($2::uuid[] IS NULL OR c.document_id = ANY ($2::uuid[]))
      ORDER BY ts_rank_cd(c.tsv, q.query) DESC, c.id
      LIMIT ${POOL}`,
    [input.question, scope],
  );

  const ids = fuseRanks([vector.rows.map((r) => r.id), text.rows.map((r) => r.id)]).slice(0, FUSED);
  const rows = await passageDetails(db, ids, input.queryVector);
  const byId = new Map(rows.map((row) => [row.chunkId, row]));
  return ids.map((id) => byId.get(id)).filter((row): row is Row => row !== undefined);
}

/**
 * The opening passages of documents (current versions only), for questions about a
 * document as a whole ("what is this about?"), which no single passage answers.
 * Documents: those given, else the ones the search ranked highest.
 */
export async function openingPassages(
  db: UserDb,
  input: { documentIds: string[]; queryVector: number[]; perDocument: number },
): Promise<Row[]> {
  if (input.documentIds.length === 0) return [];
  const { rows } = await db.query<{ id: string }>(
    `SELECT c.id FROM chunks c
       JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
      WHERE c.document_id = ANY ($1::uuid[]) AND c.ordinal < $2
      ORDER BY array_position($1::uuid[], c.document_id), c.ordinal`,
    [input.documentIds, input.perDocument],
  );
  const ids = rows.map((row) => row.id);
  const details = await passageDetails(db, ids, input.queryVector);
  const byId = new Map(details.map((row) => [row.chunkId, row]));
  return ids.map((id) => byId.get(id)).filter((row): row is Row => row !== undefined);
}

async function passageDetails(db: UserDb, ids: string[], queryVector: number[]): Promise<Row[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<{
    id: string;
    document_id: string;
    name: string;
    version_id: string;
    version_number: number;
    section: string | null;
    page_start: number | null;
    page_end: number | null;
    kind: 'text' | 'table';
    content: string;
    ordinal: number;
    similarity: number;
  }>(
    `SELECT c.id, c.document_id, d.name, c.version_id, v.version_number, c.section, c.page_start, c.page_end,
            c.kind, c.content, c.ordinal, 1 - (c.embedding <=> $2::vector) AS similarity
       FROM chunks c
       JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
       JOIN document_versions v ON v.id = c.version_id
      WHERE c.id = ANY ($1::uuid[])`,
    [ids, vectorLiteral(queryVector)],
  );
  return rows.map((row) => ({
    chunkId: row.id,
    documentId: row.document_id,
    documentName: row.name,
    versionId: row.version_id,
    versionNumber: row.version_number,
    section: row.section,
    pageStart: row.page_start,
    pageEnd: row.page_end,
    kind: row.kind,
    content: row.content,
    ordinal: row.ordinal,
    similarity: Number(row.similarity),
  }));
}

/**
 * A question about a document as a whole: "what is this document about?", "summarise
 * it", "give me an overview". Typos in the word "document" are tolerated.
 */
export function isOverviewQuestion(question: string): boolean {
  const q = question.toLowerCase();
  if (/\b(summar\w*|overview|tl;?dr|gist|main (points?|ideas?|topics?|takeaways?)|key (points|takeaways))\b/.test(q)) return true;
  // "about" must end the question: "what does the report say about revenue?" is specific.
  const aboutIt = /\babout\W*$/.test(q) && /\bwhat\b/.test(q);
  const refersToDocument = /\b(this|the|these|that|my|it)\b/.test(q) && /\b(d\w{0,3}c\w*ments?|docs?|files?|pdfs?|papers?|reports?|texts?|brief|it)\b/.test(q);
  return aboutIt && refersToDocument;
}

/** What the reranker reads: the section heading gives a passage its context. */
export function rerankText(row: Pick<Row, 'section' | 'content'>): string {
  return row.section ? `${row.section}\n${row.content}` : row.content;
}

export async function rerank(reranker: Reranker, question: string, rows: Row[]): Promise<Candidate[]> {
  const scores = await reranker.score(question, rows.map(rerankText));
  return rows.map((row, i) => ({ ...row, score: scores[i] ?? 0 })).sort((a, b) => b.score - a.score);
}

export async function embedQuestion(embedder: Embedder, question: string): Promise<number[]> {
  return embedder.embedQuery(question);
}
