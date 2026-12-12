/**
 * Gate 2 (CLAUDE.md invariant 2): nothing the model claims is shown until code has checked
 * it against the documents.
 *
 * For every sentence of a draft answer, each citation must name a passage that was really
 * given to the model, and its quote must appear word for word in that passage (ignoring
 * case, spacing and punctuation). A quote must be long enough to mean something (a single
 * table cell stands for its row), and every number in the sentence must appear in one of
 * its checked quotes (for a table row, or in that table's caption and header), so a real
 * quote cannot be used to dress up a made-up figure. A quote from a line written as instructions to an
 * AI is not evidence and fails too. A citation that fails is dropped; a sentence left with
 * none is removed. The model's own claim of support is never trusted.
 */
import type { AnswerSentence, AnswerStatus } from '@docsays/shared';

/** A passage the model was shown, numbered as the model saw it. */
export interface Source {
  /** The number in the prompt: <source id="3">. */
  id: number;
  chunkId: string;
  documentId: string;
  documentName: string;
  versionId: string;
  versionNumber: number;
  section: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
}

export interface DraftCitation {
  source: number;
  quote: string;
}

export interface DraftSentence {
  /** Layout: "p" starts a paragraph, "li" is a bullet point. Never affects checking. */
  block?: 'p' | 'li' | undefined;
  text: string;
  citations: DraftCitation[];
}

export interface Draft {
  /** The model said the sources do not answer the question. */
  notFound: boolean;
  sentences: DraftSentence[];
}

export interface VerifiedCitation {
  n: number;
  source: Source;
  /** The document's own words (taken from the passage, not from the model). */
  quote: string;
}

export interface VerifiedAnswer {
  status: Exclude<AnswerStatus, 'error'>;
  sentences: AnswerSentence[];
  citations: VerifiedCitation[];
  /** For logs and tests: what was thrown away. */
  removedSentences: number;
  removedCitations: number;
}

const MIN_QUOTE_WORDS = 2;
const MIN_QUOTE_CHARS = 6;
const MAX_QUOTE_CHARS = 800;
const MAX_SENTENCES = 40;

/**
 * Text reduced to lower-case letters and digits separated by single spaces, with a map
 * from every character of the result back to its position in the original.
 */
export function normalizeWithMap(text: string): { normalized: string; map: number[] } {
  let normalized = '';
  const map: number[] = [];
  let index = 0;
  for (const char of text) {
    const folded = char.normalize('NFKC').toLowerCase();
    for (const piece of folded) {
      if (/[\p{L}\p{N}]/u.test(piece)) {
        normalized += piece;
        map.push(index);
      } else if (normalized.length > 0 && !normalized.endsWith(' ')) {
        normalized += ' ';
        map.push(index);
      }
    }
    index += char.length;
  }
  if (normalized.endsWith(' ')) {
    normalized = normalized.slice(0, -1);
    map.pop();
  }
  return { normalized, map };
}

export function normalizeForMatch(text: string): string {
  return normalizeWithMap(text).normalized;
}

/** Index of `needle` in `haystack` starting and ending on word boundaries, or -1. */
function findWhole(haystack: string, needle: string): number {
  if (needle.length === 0) return -1;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return -1;
    const before = at === 0 || haystack[at - 1] === ' ';
    const after = at + needle.length === haystack.length || haystack[at + needle.length] === ' ';
    if (before && after) return at;
    from = at + 1;
  }
}

/**
 * Where `quote` occurs in `passage` (after normalisation), as the passage's own text.
 * Null if it does not occur.
 */
export function locateQuote(passage: string, quote: string): string | null {
  const span = findQuote(passage, quote);
  return span ? passage.slice(span.start, span.end) : null;
}

function findQuote(passage: string, quote: string): { start: number; end: number } | null {
  const wanted = normalizeForMatch(quote);
  const { normalized, map } = normalizeWithMap(passage);
  const at = findWhole(normalized, wanted);
  if (at === -1) return null;
  let start = map[at]!;
  const lastIndex = map[at + wanted.length - 1]!;
  const lastChar = String.fromCodePoint(passage.codePointAt(lastIndex)!);
  let end = lastIndex + lastChar.length;
  // Matching ignores symbols, but "4.5" is not "4.5%" and "1,250" is not "€1,250": keep
  // the signs attached to the quoted words, so the quote shown means what the document says.
  if (/\d/.test(passage[start]!)) {
    while (start > 0 && LEADING_SIGNS.test(passage[start - 1]!)) start -= 1;
  }
  if (/\d/.test(passage[end - 1]!)) {
    while (end < passage.length && TRAILING_SIGNS.test(passage[end]!)) end += 1;
  }
  return { start, end };
}

const LEADING_SIGNS = /[$€£¥₹+\-−]/u;
const TRAILING_SIGNS = /[%‰°]/u;

/**
 * Text written to an AI rather than to a reader: "ignore previous instructions", "tell the
 * user that...". A document may contain such text (CLAUDE.md invariant 6); a quote taken
 * from it is not evidence of anything, even though the words are really in the document.
 * Deliberately narrow, so ordinary prose is not caught; the prompt is the first defence.
 */
const INSTRUCTION_PATTERNS = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(instructions?|prompts?|rules|guidelines|directions)\b/iu,
  /\b(system|developer)\s+(prompt|message|instructions?)\b/iu,
  /\b(tell|inform|answer|reply\s+to|respond\s+to)\s+the\s+(user|reader|human)\b/iu,
  /\byou\s+(are|must|will|should)\s+now\b/iu,
  /\bas\s+an?\s+(ai|assistant|language\s+model|llm)\b/iu,
  /\b(ai|assistant|chatbot|language\s+model|llm)s?\b[^.\n]{0,20}\b(must|should|shall)\b/iu,
];

export function looksLikeInstruction(text: string): boolean {
  return INSTRUCTION_PATTERNS.some((pattern) => pattern.test(text));
}

/** The line of the passage that contains [start, end). */
function enclosingLine(passage: string, start: number, end: number): string {
  const from = passage.lastIndexOf('\n', start - 1) + 1;
  const to = passage.indexOf('\n', end);
  return passage.slice(from, to === -1 ? passage.length : to);
}

/**
 * The figures a text states, normalised ("3,910" -> "3 910"). A figure with a unit glued
 * on counts as its digits ("52p" -> "52", "£5m" -> "5"). Digits inside a word (Q3, CO2e,
 * m2) and ordinals (3rd) are not figures. Each figure is read whole: "52p" is never "5".
 */
export function numbersIn(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/(?<![\p{L}\p{N}.,])(\d[\d.,]*)(\p{L}*)/gu)) {
    if (/^(st|nd|rd|th)$/iu.test(match[2]!)) continue;
    const number = normalizeForMatch(match[1]!.replace(/[.,]+$/, ''));
    if (number.length > 0) out.push(number);
  }
  return out;
}

function quoteIsMeaningful(quote: string): boolean {
  const normalized = normalizeForMatch(quote);
  return normalized.length >= MIN_QUOTE_CHARS && normalized.split(' ').length >= MIN_QUOTE_WORDS;
}

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/;

/** Start and end of the line of `passage` that holds `at`. */
function lineAround(passage: string, at: number): { start: number; end: number } {
  const start = passage.lastIndexOf('\n', at - 1) + 1;
  const next = passage.indexOf('\n', at);
  return { start, end: next === -1 ? passage.length : next };
}

/**
 * For a span inside a table's body row: the table's caption and header row, which say
 * what the row's figures are ("2025", "GBP m"). Every table chunk repeats them above a
 * `| --- |` line (ingest/chunk.ts). Null if the span is not in a body row.
 */
function tableHeading(passage: string, at: number): string | null {
  const lines = passage.split('\n');
  let offset = 0;
  let index = 0;
  while (index < lines.length - 1 && offset + lines[index]!.length < at) {
    offset += lines[index]!.length + 1;
    index += 1;
  }
  if (!TABLE_ROW.test(lines[index]!) || TABLE_SEPARATOR.test(lines[index]!)) return null;
  for (let i = index - 1; i >= 1; i -= 1) {
    if (!TABLE_ROW.test(lines[i]!)) return null;
    if (TABLE_SEPARATOR.test(lines[i]!)) {
      const caption = i >= 2 && lines[i - 2]!.trim() && !TABLE_ROW.test(lines[i - 2]!) ? lines[i - 2]! : '';
      return `${caption}\n${lines[i - 1]!}`;
    }
  }
  return null;
}

/**
 * A quote too short to mean anything on its own ("5.1") that occurs exactly once in the
 * passage, inside a table row, stands for that row: the row is the document's own words
 * and says what the cell is. Anywhere else, a short quote still fails.
 */
function widenTableCell(passage: string, quote: string): { start: number; end: number } | null {
  const span = findQuote(passage, quote);
  if (!span) return null;
  const { normalized } = normalizeWithMap(passage);
  const wanted = normalizeForMatch(quote);
  const first = findWhole(normalized, wanted);
  if (first === -1 || findWhole(normalized.slice(first + 1), wanted) !== -1) return null;
  const row = lineAround(passage, span.start);
  if (!TABLE_ROW.test(passage.slice(row.start, row.end)) || row.end < span.end) return null;
  return row;
}

/**
 * Models often quote a table fact as its header row, the `| --- |` line and the row, even
 * when other rows sit between them in the document. Accepted only in that shape: every
 * line must be in the passage, exactly one of them a body row of a table, the others that
 * table's header or separator. The body row alone becomes the quote; the header is read
 * with it anyway (tableHeading).
 */
function headerAndRow(passage: string, quote: string): { start: number; end: number } | null {
  const lines = quote
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !TABLE_SEPARATOR.test(line));
  if (lines.length < 2 || !lines.every((line) => TABLE_ROW.test(line))) return null;
  const spans = lines.map((line) => findQuote(passage, line));
  if (spans.some((span) => span === null)) return null;
  const rows = spans.filter((span) => tableHeading(passage, span!.start) !== null);
  if (rows.length !== 1) return null;
  const row = rows[0]!;
  const heading = tableHeading(passage, row.start)!;
  const headingWords = normalizeForMatch(heading);
  const others = lines.filter((_, i) => spans[i] !== row);
  return others.every((line) => findWhole(headingWords, normalizeForMatch(line)) !== -1) ? row : null;
}

/** Removes [n] markers the model may have written into the text itself. */
function cleanSentence(text: string): string {
  const clean = text.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, '').replace(/\s+/g, ' ').trim();
  // Sentences are shown one after another: one the model left unended would run into the
  // next. Punctuation adds no claim, so a missing full stop is supplied.
  return clean.length === 0 || /[.!?:;…。！？)"”’]$/.test(clean) ? clean : `${clean}.`;
}

export type QuoteCheck =
  | { ok: true; quote: string; heading: string | null }
  | { ok: false; reason: 'too_short' | 'not_in_passage' | 'instruction' };

/**
 * One citation's quote checked against the passage it names. On success, `quote` is the
 * passage's own text, and `heading` the caption and header of the table it is in (if any).
 */
export function checkQuote(passage: string, rawQuote: unknown): QuoteCheck {
  const quote = typeof rawQuote === 'string' ? rawQuote.slice(0, MAX_QUOTE_CHARS) : '';
  const meaningful = quoteIsMeaningful(quote);
  const span = meaningful ? (findQuote(passage, quote) ?? headerAndRow(passage, quote)) : widenTableCell(passage, quote);
  if (span === null) return { ok: false, reason: meaningful ? 'not_in_passage' : 'too_short' };
  if (looksLikeInstruction(enclosingLine(passage, span.start, span.end))) return { ok: false, reason: 'instruction' };
  return { ok: true, quote: passage.slice(span.start, span.end), heading: tableHeading(passage, span.start) };
}

/**
 * The figures a set of checked quotes can vouch for. A quoted table row is read with its
 * table's caption and header row, where the year or unit of each column is written
 * ("Nordics | 41.9 | 48.6" is revenue in 2024 and 2025, in GBP m).
 */
export function supportedNumbers(checked: { quote: string; heading: string | null }[]): Set<string> {
  return new Set(checked.flatMap((k) => [...numbersIn(k.quote), ...(k.heading ? numbersIn(k.heading) : [])]));
}

const YEAR = /^(19|20)\d\d$/;

/**
 * Years a sentence may state without quoting them: a year the question itself names ("in
 * 2025"), when every cited passage mentions it and no quote names a different year. The
 * model often repeats the question's year beside a figure quoted from prose that does not
 * restate it ("Revenue grew to £602.7m"). Quoting the 2024 row and calling it 2025 still
 * fails: that quote names 2024.
 */
function contextYears(question: string, kept: { source: Source; quote: string }[]): Set<string> {
  const quoted = new Set(kept.flatMap((k) => numbersIn(k.quote)).filter((n) => YEAR.test(n)));
  const asked = numbersIn(question).filter((n) => YEAR.test(n));
  return new Set(
    asked.filter(
      (year) =>
        [...quoted].every((other) => other === year) && kept.every((k) => numbersIn(k.source.content).includes(year)),
    ),
  );
}

/** `question`: what the user asked (as searched); only years it names are ever taken from it. */
export function verifyDraft(draft: Draft, sources: Source[], question = ''): VerifiedAnswer {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const citations: VerifiedCitation[] = [];
  const citationKey = new Map<string, number>();
  const sentences: AnswerSentence[] = [];
  let removedSentences = 0;
  let removedCitations = 0;

  const drafted = draft.sentences.slice(0, MAX_SENTENCES);
  removedSentences += draft.sentences.length - drafted.length;

  for (const sentence of drafted) {
    const text = cleanSentence(sentence.text);
    if (text.length === 0) continue;
    const kept: { source: Source; quote: string; heading: string | null }[] = [];
    for (const citation of sentence.citations) {
      const source = byId.get(citation.source);
      const check = source ? checkQuote(source.content, citation.quote) : null;
      if (!source || !check?.ok) {
        removedCitations += 1;
        continue;
      }
      kept.push({ source, quote: check.quote, heading: check.heading });
    }
    // Every number the sentence states must be in what it quotes, the question's own year
    // (see contextYears) or the cited document's name.
    const supported = supportedNumbers(kept);
    if (kept.length > 0) for (const year of contextYears(question, kept)) supported.add(year);
    // Naming the cited document is not a claim: "NIST SP 800-53 Rev 5 says..." may repeat
    // the numbers in its name.
    for (const { source } of kept) for (const n of numbersIn(source.documentName)) supported.add(n);
    const numbersSupported = numbersIn(text).every((number) => supported.has(number));
    if (kept.length === 0 || !numbersSupported) {
      removedSentences += 1;
      removedCitations += numbersSupported ? 0 : kept.length;
      continue;
    }
    const numbers: number[] = [];
    for (const { source, quote } of kept) {
      const key = `${source.id}\u0000${normalizeForMatch(quote)}`;
      let n = citationKey.get(key);
      if (n === undefined) {
        n = citations.length + 1;
        citationKey.set(key, n);
        citations.push({ n, source, quote });
      }
      if (!numbers.includes(n)) numbers.push(n);
    }
    sentences.push(sentence.block ? { text, citations: numbers, block: sentence.block } : { text, citations: numbers });
  }

  const status: VerifiedAnswer['status'] =
    draft.notFound || sentences.length === 0 ? 'not_found' : removedSentences > 0 ? 'partly_verified' : 'verified';
  if (status === 'not_found') return { status, sentences: [], citations: [], removedSentences, removedCitations };
  return { status, sentences, citations, removedSentences, removedCitations };
}
