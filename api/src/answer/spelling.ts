/**
 * Spelling correction for questions, towards the words the user's own documents contain.
 *
 * "what is th deploment flow ?" is searched as "what is th deployment flow ?": a word that
 * appears in none of the user's current documents is replaced by the closest word that
 * does, if one is close enough (trigram similarity, then edit distance). It cannot invent
 * vocabulary: every replacement is a word from the user's documents. Search uses the
 * corrected text; the answering model is still given the question exactly as typed.
 *
 * Runs inside the caller's withUser, so only the asking user's words are ever considered
 * (CLAUDE.md invariant 1), and only those of current versions (invariant 4).
 */
import type { UserDb } from '../db/index.js';

export interface Correction {
  from: string;
  to: string;
}

const MIN_LENGTH = 4;
const MAX_LENGTH = 40;
const MIN_SIMILARITY = 0.3;
const CANDIDATES = 8;

/** Lower-cased words worth checking: 4 to 40 letters, in order of first appearance. */
export function wordsToCheck(question: string): string[] {
  const words = (question.toLowerCase().match(/\p{L}+/gu) ?? []).filter(
    (w) => w.length >= MIN_LENGTH && w.length <= MAX_LENGTH,
  );
  return [...new Set(words)];
}

/** Edits allowed for a word of this length: short words need a closer match. */
export function maxEdits(length: number): number {
  if (length <= 5) return 1;
  if (length <= 9) return 2;
  return 3;
}

/** Optimal string alignment distance: insertions, deletions, substitutions, swaps. */
export function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, (_, i) => {
    const row = new Array<number>(cols).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j < cols; j += 1) d[0]![j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, d[i - 2]![j - 2]! + 1);
      d[i]![j] = best;
    }
  }
  return d[a.length]![b.length]!;
}

/**
 * The best replacement for a word among candidate terms (with their trigram similarity),
 * or null. Fewest edits wins, then the higher similarity, then alphabetical order.
 */
export function pickCorrection(word: string, candidates: { term: string; similarity: number }[]): string | null {
  const limit = maxEdits(word.length);
  let best: { term: string; edits: number; similarity: number } | null = null;
  for (const candidate of candidates) {
    if (candidate.term === word || candidate.similarity < MIN_SIMILARITY) continue;
    const edits = editDistance(word, candidate.term);
    if (edits > limit) continue;
    if (
      !best ||
      edits < best.edits ||
      (edits === best.edits && candidate.similarity > best.similarity) ||
      (edits === best.edits && candidate.similarity === best.similarity && candidate.term < best.term)
    ) {
      best = { term: candidate.term, edits, similarity: candidate.similarity };
    }
  }
  return best?.term ?? null;
}

/** Replaces each corrected word, whole words only, keeping a leading capital. */
export function applyCorrections(question: string, corrections: Correction[]): string {
  let text = question;
  for (const { from, to } of corrections) {
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${from}(?![\\p{L}\\p{N}])`, 'giu'), (match) =>
      match[0] !== match[0]!.toLowerCase() ? to[0]!.toUpperCase() + to.slice(1) : to,
    );
  }
  return text;
}

/**
 * Corrects a question against the user's current documents (all of them, or the chosen
 * ones). Returns the text to search with and what was changed; nothing changes when every
 * word is known or nothing is close enough.
 */
export async function correctQuestion(
  db: UserDb,
  input: { question: string; documentIds: string[] | null },
): Promise<{ text: string; corrections: Correction[] }> {
  const words = wordsToCheck(input.question);
  if (words.length === 0) return { text: input.question, corrections: [] };
  const scope = input.documentIds && input.documentIds.length > 0 ? input.documentIds : null;

  // Known in any form: "employees" when the documents say "employee" is not a typo.
  const known = await db.query<{ word: string }>(
    `SELECT q.word FROM unnest($1::text[]) AS q(word)
      WHERE EXISTS (
        SELECT 1 FROM version_terms t
         WHERE (t.term = q.word OR t.stem = term_stem(q.word))
           AND EXISTS (SELECT 1 FROM documents d WHERE d.current_version_id = t.version_id)
           AND ($2::uuid[] IS NULL OR t.document_id = ANY ($2::uuid[])))`,
    [words, scope],
  );
  const knownSet = new Set(known.rows.map((r) => r.word));
  const unknown = words.filter((w) => !knownSet.has(w));
  if (unknown.length === 0) return { text: input.question, corrections: [] };

  const { rows } = await db.query<{ word: string; term: string; similarity: number }>(
    `SELECT w.word, best.term, best.similarity
       FROM unnest($1::text[]) AS w(word)
      CROSS JOIN LATERAL (
        SELECT t.term, max(similarity(t.term, w.word)) AS similarity
          FROM version_terms t
         WHERE t.term % w.word
           AND EXISTS (SELECT 1 FROM documents d WHERE d.current_version_id = t.version_id)
           AND ($2::uuid[] IS NULL OR t.document_id = ANY ($2::uuid[]))
         GROUP BY t.term
         ORDER BY 2 DESC, t.term
         LIMIT ${CANDIDATES}) AS best`,
    [unknown, scope],
  );
  const byWord = new Map<string, { term: string; similarity: number }[]>();
  for (const row of rows) {
    const list = byWord.get(row.word) ?? [];
    list.push({ term: row.term, similarity: Number(row.similarity) });
    byWord.set(row.word, list);
  }
  const corrections: Correction[] = [];
  for (const word of unknown) {
    const to = pickCorrection(word, byWord.get(word) ?? []);
    if (to) corrections.push({ from: word, to });
  }
  return { text: applyCorrections(input.question, corrections), corrections };
}
