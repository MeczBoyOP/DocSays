/**
 * Blocks to chunks: the units that are embedded, searched and quoted.
 *
 * - Text follows the document's structure: a heading always starts a new chunk, and its
 *   text opens that chunk's content (so headings can be searched and quoted too).
 *   Paragraphs are packed up to a target size and a text chunk never passes maxChars.
 *   Consecutive chunks of one section share a little overlap (shrunk or dropped when it
 *   would not fit) so a sentence cut at the boundary is still findable.
 * - Tables are never split inside a row. A table too long for one chunk is cut between
 *   rows, and every piece repeats the caption and the header row, so each chunk can be
 *   read (and quoted) on its own.
 * - Every chunk records its section heading path, page range, kind and source.
 */
import type { Block, BlockSource, TableBlock } from './types.js';

export interface Chunk {
  ordinal: number;
  kind: 'text' | 'table';
  source: BlockSource;
  section: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
}

export interface ChunkOptions {
  /** Aim for text chunks about this long (characters; ~4 per token). */
  targetChars: number;
  /** Hard ceiling for one text chunk. */
  maxChars: number;
  /** How much of the end of one text chunk starts the next. */
  overlapChars: number;
  /** Aim for table chunks about this long. */
  tableTargetChars: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = {
  targetChars: 1200,
  maxChars: 1800,
  overlapChars: 200,
  tableTargetChars: 1600,
};

interface Part {
  text: string;
  page: number | null;
  source: BlockSource;
}

const SENTENCE_END = /(?<=[.!?…])\s+(?=["“'(\[]?[A-Z0-9])/;

/** Splits text into pieces no longer than `max`, at sentence ends, else at spaces. */
export function splitLongText(text: string, max: number): string[] {
  const sentences = text.split(SENTENCE_END);
  const pieces: string[] = [];
  let current = '';
  const push = (piece: string): void => {
    if (piece.trim()) pieces.push(piece.trim());
  };
  for (const sentence of sentences) {
    if (sentence.length > max) {
      push(current);
      current = '';
      // No sentence break small enough: cut at word boundaries.
      let rest = sentence;
      while (rest.length > max) {
        let cut = rest.lastIndexOf(' ', max);
        if (cut <= 0) cut = max;
        push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      current = rest;
      continue;
    }
    if (current && current.length + 1 + sentence.length > max) {
      push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  push(current);
  return pieces;
}

/** The last whole sentences of `text`, up to about `max` characters. */
function tailOverlap(text: string, max: number): string {
  if (max <= 0) return '';
  const sentences = text.split(SENTENCE_END);
  let tail = '';
  for (let i = sentences.length - 1; i >= 0; i -= 1) {
    const candidate = tail ? `${sentences[i]} ${tail}` : sentences[i]!;
    if (candidate.length > max) break;
    tail = candidate;
  }
  return tail.trim();
}

function escapeCell(cell: string): string {
  return cell.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim();
}

export function renderRow(cells: string[]): string {
  return `| ${cells.map(escapeCell).join(' | ')} |`;
}

function pageRange(pages: (number | null)[]): { pageStart: number | null; pageEnd: number | null } {
  const known = pages.filter((page): page is number => page !== null);
  if (known.length === 0) return { pageStart: null, pageEnd: null };
  return { pageStart: Math.min(...known), pageEnd: Math.max(...known) };
}

type Placed = Part & { role: 'heading' | 'overlap' | 'text' };

export function chunkBlocks(blocks: Block[], options: ChunkOptions = DEFAULT_CHUNK_OPTIONS): Chunk[] {
  const chunks: Chunk[] = [];
  const headings: { level: number; text: string }[] = [];
  // Heading text not yet written into a chunk. It opens the next chunk's content, so a
  // heading can be found and quoted like any other text, and back-to-back headings all
  // survive (the section path only keeps the latest one at each level).
  let pending: Part[] = [];
  let parts: Placed[] = [];
  let hasNew = false;

  const section = (): string | null => {
    if (headings.length === 0) return null;
    const path = headings.map((h) => h.text).join(' > ');
    return path.length > 300 ? `…${path.slice(-299)}` : path;
  };

  const emit = (chunk: Omit<Chunk, 'ordinal'>): void => {
    chunks.push({ ordinal: chunks.length, ...chunk });
  };

  const emitText = (list: Part[]): void => {
    emit({
      kind: 'text',
      source: list.some((part) => part.source === 'vision') ? 'vision' : 'file',
      section: section(),
      ...pageRange(list.map((part) => part.page)),
      content: list.map((part) => part.text).join('\n\n'),
    });
  };

  /** Emits the parts gathered so far, keeping up to `overlapBudget` characters as overlap. */
  const flushText = (overlapBudget: number): void => {
    if (!hasNew || parts.length === 0) {
      parts = [];
      hasNew = false;
      return;
    }
    emitText(parts);
    const last = parts[parts.length - 1]!;
    const overlap = overlapBudget > 0 ? tailOverlap(last.text, Math.min(options.overlapChars, overlapBudget)) : '';
    parts = overlap ? [{ text: overlap, page: last.page, source: last.source, role: 'overlap' }] : [];
    hasNew = false;
  };

  const lengthWith = (piece: string): number =>
    parts.reduce((sum, part) => sum + part.text.length + 2, 0) + piece.length;

  /** Adds one piece (never longer than maxChars) without letting the chunk pass maxChars. */
  const place = (piece: string, page: number | null, source: BlockSource): void => {
    if (pending.length > 0) {
      parts = [...pending.map((part): Placed => ({ ...part, role: 'heading' })), ...parts];
      pending = [];
    }
    if (hasNew && lengthWith(piece) > options.targetChars) flushText(options.maxChars - piece.length - 2);
    if (lengthWith(piece) > options.maxChars) {
      parts = parts.filter((part) => part.role !== 'overlap');
      if (parts.length > 0 && lengthWith(piece) > options.maxChars) {
        // Only headings are left and they do not fit with this piece: they go on their own.
        hasNew = true;
        flushText(0);
      }
    }
    parts.push({ text: piece, page, source, role: 'text' });
    hasNew = true;
  };

  const addText = (text: string, page: number | null, source: BlockSource): void => {
    const pieces = text.length > options.maxChars ? splitLongText(text, options.targetChars) : [text];
    for (const piece of pieces) place(piece, page, source);
  };

  const addHeading = (text: string, level: number, page: number | null, source: BlockSource): void => {
    flushText(0);
    while (headings.length > 0 && headings[headings.length - 1]!.level >= level) headings.pop();
    headings.push({ level, text });
    const pieces = text.length > options.maxChars ? splitLongText(text, options.targetChars) : [text];
    for (const piece of pieces) {
      const waiting = pending.reduce((sum, part) => sum + part.text.length + 2, 0);
      if (pending.length > 0 && waiting + piece.length > options.targetChars) {
        // A long run of headings with no text between them: they become a chunk of their own.
        emitText(pending);
        pending = [];
      }
      pending.push({ text: piece, page, source });
    }
  };

  const addTable = (table: TableBlock): void => {
    flushText(0);
    const header = renderRow(table.header);
    const separator = renderRow(table.header.map(() => '---'));
    if (table.rows.length === 0 && [table.caption ?? '', header, separator].join('\n').length > options.maxChars) {
      // A header-only "table" this long is text laid out in cells: chunk it as text.
      for (const text of [table.caption, ...table.header]) {
        if (text && text.trim()) addText(text.trim(), table.pageStart, table.source);
      }
      return;
    }
    // Headings waiting for content open the table's first chunk.
    const lead = pending.map((part) => part.text);
    pending = [];
    const rowPages = table.rowPages ?? table.rows.map(() => table.pageStart);
    const rows = table.rows.map((row, i) => ({ text: renderRow(row), page: rowPages[i] ?? table.pageStart }));
    const prefix = (continued: boolean): string[] => {
      const caption = table.caption ? `${table.caption}${continued ? ' (continued)' : ''}` : continued ? '(table continued)' : null;
      return [...(continued ? [] : lead), ...(caption ? [caption] : []), header, separator];
    };

    if (rows.length === 0) {
      emit({
        kind: 'table',
        source: table.source,
        section: section(),
        pageStart: table.pageStart,
        pageEnd: table.pageEnd,
        content: prefix(false).join('\n'),
      });
      return;
    }
    let index = 0;
    let continued = false;
    while (index < rows.length) {
      const lines = prefix(continued);
      let length = lines.join('\n').length;
      const taken: typeof rows = [];
      // Always take at least one whole row (a row is never split, however long); then add
      // rows while they fit.
      while (index < rows.length && (taken.length === 0 || length + 1 + rows[index]!.text.length <= options.tableTargetChars)) {
        taken.push(rows[index]!);
        length += 1 + rows[index]!.text.length;
        index += 1;
      }
      const pages = taken.map((row) => row.page);
      const range = pageRange(pages);
      emit({
        kind: 'table',
        source: table.source,
        section: section(),
        pageStart: range.pageStart ?? table.pageStart,
        pageEnd: range.pageEnd ?? table.pageEnd,
        content: [...lines, ...taken.map((row) => row.text)].join('\n'),
      });
      continued = true;
    }
  };

  for (const block of blocks) {
    if (block.type === 'heading') {
      addHeading(block.text, block.level, block.page, block.source);
    } else if (block.type === 'paragraph') {
      addText(block.text, block.page, block.source);
    } else {
      addTable(block);
    }
  }
  flushText(0);
  if (pending.length > 0) emitText(pending);
  return chunks;
}

/**
 * What gets embedded for a chunk: the document title and section heading first, so a
 * chunk deep inside "Annual report > Revenue" can be found by those words too.
 */
export function embeddingText(title: string, chunk: Pick<Chunk, 'section' | 'content'>): string {
  return [title, chunk.section, '', chunk.content].filter((line) => line !== null).join('\n');
}
