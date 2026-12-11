/**
 * Gate 2 (CLAUDE.md invariant 2): nothing the model claims is shown until code has checked
 * it against the documents.
 *
 * For every sentence of a draft answer, each citation must name a passage that was really
 * given to the model, and its quote must appear word for word in that passage (ignoring
 * case, spacing and punctuation). A quote must be long enough to mean something, and every
 * number in the sentence must appear in one of its checked quotes, so a real quote cannot
 * be used to dress up a made-up figure. A quote from a line written as instructions to an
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

/** Standalone numbers in a sentence (not parts of words such as Q3 or 3rd), normalised. */
export function numbersIn(text: string): string[] {
  const found = text.match(/(?<![\p{L}\p{N}])\d[\d.,]*(?![\p{L}])/gu) ?? [];
  return found.map((raw) => normalizeForMatch(raw.replace(/[.,]+$/, ''))).filter((n) => n.length > 0);
}

function quoteIsMeaningful(quote: string): boolean {
  const normalized = normalizeForMatch(quote);
  return normalized.length >= MIN_QUOTE_CHARS && normalized.split(' ').length >= MIN_QUOTE_WORDS;
}

/** Removes [n] markers the model may have written into the text itself. */
function cleanSentence(text: string): string {
  return text.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, '').replace(/\s+/g, ' ').trim();
}

export function verifyDraft(draft: Draft, sources: Source[]): VerifiedAnswer {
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
    const kept: { source: Source; quote: string }[] = [];
    for (const citation of sentence.citations) {
      const source = byId.get(citation.source);
      const quote = typeof citation.quote === 'string' ? citation.quote.slice(0, MAX_QUOTE_CHARS) : '';
      const span = source && quoteIsMeaningful(quote) ? findQuote(source.content, quote) : null;
      if (!source || span === null || looksLikeInstruction(enclosingLine(source.content, span.start, span.end))) {
        removedCitations += 1;
        continue;
      }
      kept.push({ source, quote: source.content.slice(span.start, span.end) });
    }
    // Every number the sentence states must be in what it quotes.
    const quoted = kept.map((k) => normalizeForMatch(k.quote));
    const numbersSupported = numbersIn(text).every((number) => quoted.some((q) => findWhole(q, number) !== -1));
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
    sentences.push({ text, citations: numbers });
  }

  const status: VerifiedAnswer['status'] =
    draft.notFound || sentences.length === 0 ? 'not_found' : removedSentences > 0 ? 'partly_verified' : 'verified';
  if (status === 'not_found') return { status, sentences: [], citations: [], removedSentences, removedCitations };
  return { status, sentences, citations, removedSentences, removedCitations };
}
