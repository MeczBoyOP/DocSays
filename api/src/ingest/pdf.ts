/**
 * PDF reading, page by page, from the PDF's own text layer.
 *
 * Text pieces keep the PDF's content order, which is the reading order the author wrote
 * (two-column layouts included). Pieces on the same baseline form a line; wide gaps
 * inside a line split it into cells. Three or more consecutive lines with aligned cells
 * are read as a table. Pages with no text layer (scans) or mostly tables are flagged so
 * the vision model can transcribe them from an image instead.
 */
import { getDocument, OPS, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Block, TableBlock } from './types.js';
import { IngestError } from './types.js';

interface TextPiece {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
}

interface Cell {
  x: number;
  xEnd: number;
  text: string;
}

export interface Line {
  y: number;
  size: number;
  cells: Cell[];
  text: string;
  /** Rotation in degrees, for text that is not horizontal (its x and y are in its own frame). */
  angle?: number;
}

export type VisionReason = 'scan' | 'tables';

export interface PdfPageResult {
  page: number;
  blocks: Block[];
  textChars: number;
  /** Why this page should be read from an image instead, if it should. */
  visionReason: VisionReason | null;
}

/** Images larger than this many pixels are skipped (a 600 dpi A4 scan is about 35M). */
const MAX_IMAGE_PIXELS = 40_000_000;

export async function openPdf(bytes: Buffer): Promise<PDFDocumentProxy> {
  // pdf.js takes ownership of the array it is given; pass a copy.
  const task = getDocument({
    data: new Uint8Array(bytes),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    stopAtErrors: false,
    maxImageSize: MAX_IMAGE_PIXELS,
  });
  try {
    return await task.promise;
  } catch (err) {
    // A failed open still holds the whole file and pdf.js's state: release it, or every
    // rejected upload stays in memory for the life of the process.
    await task.destroy().catch(() => undefined);
    const name = (err as { name?: string } | null)?.name;
    if (name === 'PasswordException') {
      throw new IngestError('This PDF is password-protected. Remove the password and upload it again.');
    }
    if (name === 'InvalidPDFException') {
      throw new IngestError('This PDF is damaged or is not a real PDF, so it cannot be read.');
    }
    throw new IngestError('This PDF could not be opened. It may be damaged.');
  }
}

/** Where a piece sits in its own text frame (rotated text is turned back to read left to right). */
function frameOf(piece: TextPiece): { x: number; y: number; size: number; angle: number } {
  const [a = 0, b = 0] = piece.transform;
  const x = piece.transform[4] ?? 0;
  const y = piece.transform[5] ?? 0;
  const size = Math.hypot(a, b) || piece.height || 10;
  if (a > 0 && Math.abs(b) <= a * 0.05) return { x, y, size, angle: 0 };
  // Rotated text (a sideways table, a landscape table on a portrait page): express the
  // position in the text's own frame, so its rows and columns can be read like any other.
  const theta = Math.atan2(b, a);
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  return { x: x * cos + y * sin, y: -x * sin + y * cos, size, angle: Math.round((theta * 180) / Math.PI) || 360 };
}

/** Characters (non-space) on the page that are not horizontal. */
function rotatedChars(pieces: TextPiece[]): { rotated: number; total: number } {
  let rotated = 0;
  let total = 0;
  for (const piece of pieces) {
    const chars = piece.str.replace(/\s/g, '').length;
    total += chars;
    if (frameOf(piece).angle !== 0) rotated += chars;
  }
  return { rotated, total };
}

/** Groups text pieces into lines, and lines into cells at wide gaps. */
export function buildLines(pieces: TextPiece[]): Line[] {
  type Seg = { x: number; xEnd: number; text: string; size: number };
  type Raw = { y: number; size: number; angle: number; segs: Seg[] };
  const raw: Raw[] = [];
  let current: Raw | null = null;
  let breakNext = false;
  for (const piece of pieces) {
    const text = piece.str;
    if (text.trim() === '') {
      if (piece.hasEOL) breakNext = true;
      continue;
    }
    const { x, y, size, angle } = frameOf(piece);
    const sameLine =
      current !== null && !breakNext && current.angle === angle && Math.abs(current.y - y) <= Math.max(2, current.size * 0.45);
    if (!sameLine) {
      current = { y, size, angle, segs: [] };
      raw.push(current);
    }
    current!.segs.push({ x, xEnd: x + piece.width, text, size });
    current!.size = Math.max(current!.size, size);
    breakNext = piece.hasEOL === true;
  }

  return raw.map((line) => {
    const segs = [...line.segs].sort((a, b) => a.x - b.x);
    const cells: Cell[] = [];
    for (const seg of segs) {
      const last = cells[cells.length - 1];
      const gap = last ? seg.x - last.xEnd : Infinity;
      if (!last || gap > Math.max(seg.size * 1.2, 8)) {
        cells.push({ x: seg.x, xEnd: seg.xEnd, text: seg.text.trim() });
      } else {
        const joiner = gap > seg.size * 0.12 && !last.text.endsWith(' ') ? ' ' : '';
        last.text = (last.text + joiner + seg.text).replace(/\s+/g, ' ').trim();
        last.xEnd = Math.max(last.xEnd, seg.xEnd);
      }
    }
    const kept = cells.filter((cell) => cell.text !== '');
    const out: Line = { y: line.y, size: line.size, cells: kept, text: kept.map((cell) => cell.text).join(' ') };
    if (line.angle !== 0) out.angle = line.angle;
    return out;
  }).filter((line) => line.cells.length > 0);
}

const CAPTION = /^(table|tab\.)\s*[\dIVX]+[.:)]?\s/i;
const PAGE_NUMBER = /^(page\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?$/i;
/** A cell that holds a figure rather than words: 12, -4.5, (1,200), 8%, $3.1, EUR 40. */
const NUMERIC = /^[-+−–(]?\s*([$€£¥]|[A-Z]{3}\s)?\s*[-+−–]?\d[\d,.\s]*\s*(%|[kKmMbB]n?)?\)?$/;

interface TableRun {
  start: number;
  end: number; // exclusive
}

/** The upper median: robust to a wider gap under the header and to the odd wrapped line. */
function typicalGap(gaps: number[]): number | null {
  if (gaps.length === 0) return null;
  const sorted = [...gaps].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** A gap clearly smaller than the table's usual row pitch: the same row, wrapped. */
function isWrapGap(gap: number, pitch: number | null): boolean {
  return pitch !== null && gap < pitch * 0.85;
}

/**
 * Finds runs of 3+ consecutive multi-cell lines that share columns. A run may also hold
 * single-cell lines: the wrapped second line of a cell (closer to the line above than rows
 * usually are), and group labels such as "Operating expenses" (in the first column, with
 * the table going on right after). Neither may end the table.
 */
export function findTableRuns(lines: Line[]): TableRun[] {
  const runs: TableRun[] = [];
  const tooFar = (a: Line, b: Line): boolean => Math.abs(a.y - b.y) > b.size * 3.5;
  let i = 0;
  while (i < lines.length) {
    const first = lines[i]!;
    if (first.cells.length < 2) {
      i += 1;
      continue;
    }
    let minX = first.cells[0]!.x;
    let maxX = first.cells[first.cells.length - 1]!.xEnd;
    let multi = 1;
    let end = i + 1;
    const gaps: number[] = [];
    let j = i + 1;
    while (j < lines.length) {
      const line = lines[j]!;
      const previous = lines[j - 1]!;
      if (tooFar(previous, line)) break;
      const gap = Math.abs(previous.y - line.y);
      if (line.cells.length >= 2) {
        multi += 1;
        gaps.push(gap);
        minX = Math.min(minX, line.cells[0]!.x);
        maxX = Math.max(maxX, line.cells[line.cells.length - 1]!.xEnd);
        j += 1;
        end = j;
        continue;
      }
      const cell = line.cells[0]!;
      if (cell.text.length > 80 || cell.x < minX - 6 || cell.xEnd > maxX + 24) break;
      if (isWrapGap(gap, typicalGap(gaps))) {
        // The wrapped second line of a cell in the row above.
        j += 1;
        end = j;
        continue;
      }
      // A group label: only in the first column, and only if the table goes on after it.
      if (cell.x > minX + 12) break;
      let k = j + 1;
      let continues = false;
      while (k < lines.length && k <= j + 2 && !tooFar(lines[k - 1]!, lines[k]!)) {
        if (lines[k]!.cells.length >= 2) {
          continues = true;
          break;
        }
        k += 1;
      }
      if (!continues) break;
      j += 1;
    }
    if (multi >= 3 && sharesColumns(lines.slice(i, end))) {
      runs.push({ start: i, end });
    }
    i = end;
  }
  return runs;
}

function columnAnchors(lines: Line[]): number[] {
  const template = lines.reduce((best, line) => (line.cells.length > best.cells.length ? line : best), lines[0]!);
  return template.cells.map((cell) => cell.x);
}

function columnOf(cell: Cell, anchors: number[]): number {
  const centre = (cell.x + cell.xEnd) / 2;
  let column = 0;
  for (let c = 0; c < anchors.length; c += 1) {
    // Right-aligned numbers start later than their header; their centre still falls
    // past the column's left edge (with a little slack).
    if (centre >= anchors[c]! - 6) column = c;
  }
  return column;
}

function sharesColumns(lines: Line[]): boolean {
  const anchors = columnAnchors(lines);
  if (anchors.length < 2) return false;
  // Most multi-cell lines must spread over at least two different columns. (Single-cell
  // lines in a run are labels or wrapped text, and say nothing about the columns.)
  const multi = lines.filter((line) => line.cells.length >= 2);
  const spread = multi.filter((line) => new Set(line.cells.map((cell) => columnOf(cell, anchors))).size >= 2);
  return multi.length > 0 && spread.length / multi.length >= 0.75;
}

/**
 * One table from a run of lines. Physical lines are grouped into logical rows first: a
 * line belongs to the row above when it sits clearly closer to it than the table's usual
 * row pitch, or when its first column is empty and it holds words, not figures (the
 * wrapped rest of a cell, or the second line of a two-line header). A row is never split.
 */
export function linesToTable(lines: Line[], caption: string | null, page: number): TableBlock {
  const anchors = columnAnchors(lines);
  const toRow = (line: Line): string[] => {
    const row = anchors.map(() => '');
    for (const cell of line.cells) {
      const c = columnOf(cell, anchors);
      row[c] = row[c] ? `${row[c]} ${cell.text}` : cell.text;
    }
    return row;
  };
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i += 1) gaps.push(Math.abs(lines[i - 1]!.y - lines[i]!.y));
  const pitch = typicalGap(gaps);

  const rows: string[][] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const row = toRow(lines[i]!);
    const above = rows[rows.length - 1];
    const continues =
      above !== undefined &&
      (isWrapGap(gaps[i - 1]!, pitch) ||
        (row[0] === '' && above[0] !== '' && row.every((cell) => cell === '' || !NUMERIC.test(cell))));
    if (continues) {
      row.forEach((cell, c) => {
        if (cell) above[c] = joinWrapped(above[c]!, cell);
      });
    } else {
      rows.push(row);
    }
  }
  const [header, ...body] = rows;
  return {
    type: 'table',
    caption,
    header: header!,
    rows: body,
    pageStart: page,
    pageEnd: page,
    source: 'file',
  };
}

/** Joins a wrapped line to the text before it, undoing a hyphen split inside a word. */
function joinWrapped(before: string, after: string): string {
  if (!before) return after;
  return /[A-Za-z]-$/.test(before) && /^[a-z]/.test(after) ? before.slice(0, -1) + after : `${before} ${after}`;
}

function medianSize(lines: Line[]): number {
  const sizes = lines.flatMap((line) => Array<number>(Math.min(line.text.length, 200)).fill(line.size)).sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length / 2)] ?? 10;
}

/**
 * Turns one page's lines into heading, paragraph and table blocks. The body size (what a
 * heading must be clearly larger than) comes from the lines outside tables, so a page
 * dominated by small table text does not turn its body lines into headings.
 */
export function linesToBlocks(
  input: Line[],
  page: number,
  bodySize?: number,
  /** The body size seen so far in the document, for pages with too little prose of their own. */
  documentBodySize?: number,
): { blocks: Block[]; tableLines: number; prose: Line[] } {
  // Bare page numbers in the first or last line are furniture, not content.
  const lines = input.filter((line, index) => {
    const edge = index === 0 || index === input.length - 1;
    return !(edge && PAGE_NUMBER.test(line.text));
  });
  const runs = findTableRuns(lines);
  const runAt = new Map(runs.map((run) => [run.start, run]));
  const inTable = new Uint8Array(lines.length);
  for (const run of runs) inTable.fill(1, run.start, run.end);
  const prose = lines.filter((_, index) => inTable[index] === 0);
  const proseChars = prose.reduce((sum, line) => sum + line.text.length, 0);
  const body =
    bodySize ??
    (proseChars >= 200 || documentBodySize === undefined
      ? medianSize(proseChars >= 60 ? prose : lines)
      : documentBodySize);

  // A heading is one short cell, clearly larger than body text, that does not end like a
  // sentence.
  const headingLevel = (line: Line): number | null => {
    if (line.cells.length !== 1 || line.size < body * 1.2) return null;
    if (line.text.length > 120 || /[.;,]$/.test(line.text)) return null;
    const ratio = line.size / body;
    return ratio >= 1.8 ? 1 : ratio >= 1.4 ? 2 : 3;
  };

  const blocks: Block[] = [];
  let tableLines = 0;
  let paragraph: { text: string; last: Line } | null = null;
  const flush = (): void => {
    if (paragraph) blocks.push({ type: 'paragraph', text: paragraph.text, page, source: 'file' });
    paragraph = null;
  };

  let i = 0;
  while (i < lines.length) {
    const run = runAt.get(i);
    if (run) {
      // A caption is the paragraph line right before the table, if it looks like one.
      let caption: string | null = null;
      const p = paragraph as { text: string; last: Line } | null;
      if (p && CAPTION.test(p.last.text)) {
        caption = p.last.text;
        const remaining = p.text.slice(0, p.text.length - p.last.text.length).trim();
        paragraph = remaining ? { text: remaining, last: p.last } : null;
      }
      flush();
      blocks.push(linesToTable(lines.slice(run.start, run.end), caption, page));
      tableLines += run.end - run.start;
      i = run.end;
      continue;
    }
    const line = lines[i]!;
    const level = headingLevel(line);
    if (level !== null) {
      flush();
      // A heading that wraps continues on the next lines at the same size and spacing.
      let text = line.text;
      let last = line;
      let k = i + 1;
      while (
        k < lines.length &&
        k - i < 4 &&
        !runAt.has(k) &&
        lines[k]!.cells.length === 1 &&
        Math.abs(lines[k]!.size - line.size) <= 0.5 &&
        Math.abs(last.y - lines[k]!.y) <= line.size * 1.6 &&
        text.length + lines[k]!.text.length <= 300
      ) {
        text = joinWrapped(text, lines[k]!.text);
        last = lines[k]!;
        k += 1;
      }
      blocks.push({ type: 'heading', level, text, page, source: 'file' });
      i = k;
      continue;
    }
    const current = paragraph as { text: string; last: Line } | null;
    const gap = current ? Math.abs(current.last.y - line.y) : 0;
    if (current && gap <= line.size * 1.9) {
      paragraph = { text: joinWrapped(current.text, line.text), last: line };
    } else {
      flush();
      paragraph = { text: line.text, last: line };
    }
    i += 1;
  }
  flush();
  return { blocks, tableLines, prose };
}

/** Text that is the same on every page it appears on, page numbers and dates aside. */
function furnitureKey(text: string): string {
  return text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
}

interface PageEdges {
  top: string[];
  bottom: string[];
}

/** Indexes of the two highest and two lowest horizontal lines on a page. */
function edgeIndexes(lines: Line[]): { top: number[]; bottom: number[] } {
  const horizontal = lines.map((line, index) => ({ line, index })).filter(({ line }) => line.angle === undefined);
  const byY = [...horizontal].sort((a, b) => b.line.y - a.line.y);
  return { top: byY.slice(0, 2).map((e) => e.index), bottom: byY.slice(-2).map((e) => e.index) };
}

function pageEdges(lines: Line[]): PageEdges {
  const { top, bottom } = edgeIndexes(lines);
  return { top: top.map((i) => furnitureKey(lines[i]!.text)), bottom: bottom.map((i) => furnitureKey(lines[i]!.text)) };
}

/**
 * Removes running headers and footers: a line at the top (or bottom) of this page whose
 * text, digits aside, is also at the top (or bottom) of a nearby page. Lines that are part
 * of a table with three or more columns are kept (a table header repeated on every page
 * is the table's, not furniture).
 */
function dropRunningFurniture(lines: Line[], neighbours: PageEdges[]): Line[] {
  if (neighbours.length === 0 || lines.length === 0) return lines;
  const tops = new Set(neighbours.flatMap((edges) => edges.top));
  const bottoms = new Set(neighbours.flatMap((edges) => edges.bottom));
  const protectedLines = new Set<number>();
  for (const run of findTableRuns(lines)) {
    for (let i = run.start; i < run.end; i += 1) if (lines[i]!.cells.length >= 3) protectedLines.add(i);
  }
  const { top, bottom } = edgeIndexes(lines);
  const drop = new Set<number>();
  for (const i of top) if (!protectedLines.has(i) && lines[i]!.text.length <= 200 && tops.has(furnitureKey(lines[i]!.text))) drop.add(i);
  for (const i of bottom) if (!protectedLines.has(i) && lines[i]!.text.length <= 200 && bottoms.has(furnitureKey(lines[i]!.text))) drop.add(i);
  return drop.size === 0 ? lines : lines.filter((_, i) => !drop.has(i));
}

interface PageText {
  lines: Line[];
  rotated: number;
  total: number;
}

/**
 * Per open document: the text of pages read ahead (to compare running headers and
 * footers with the next pages) and the edge lines of recent pages. Pages are read in
 * order, so each page's text is extracted once and only a few pages are held at a time.
 */
interface DocCache {
  ahead: Map<number, PageText>;
  edges: Map<number, PageEdges>;
  /** Characters of prose (non-table) text by font size, over the pages read so far. */
  sizes: Map<number, number>;
}
const docCaches = new WeakMap<object, DocCache>();

function cacheFor(doc: PDFDocumentProxy): DocCache {
  let cache = docCaches.get(doc);
  if (!cache) {
    cache = { ahead: new Map(), edges: new Map(), sizes: new Map() };
    docCaches.set(doc, cache);
  }
  return cache;
}

/** The median prose font size over the pages read so far, once there is enough of it. */
function documentBodySize(cache: DocCache): number | undefined {
  const total = [...cache.sizes.values()].reduce((sum, chars) => sum + chars, 0);
  if (total < 200) return undefined;
  let seen = 0;
  for (const size of [...cache.sizes.keys()].sort((a, b) => a - b)) {
    seen += cache.sizes.get(size)!;
    if (seen > total / 2) return size;
  }
  return undefined;
}

async function extractText(page: PDFPageProxy): Promise<PageText> {
  const content = await page.getTextContent();
  const pieces = content.items.filter((item): item is TextPiece & typeof item => 'str' in item) as unknown as TextPiece[];
  return { lines: buildLines(pieces), ...rotatedChars(pieces) };
}

async function edgesOf(doc: PDFDocumentProxy, cache: DocCache, pageNumber: number, current: number): Promise<PageEdges> {
  const known = cache.edges.get(pageNumber);
  if (known) return known;
  const page = await doc.getPage(pageNumber);
  let text: PageText;
  try {
    text = await extractText(page);
  } finally {
    page.cleanup();
  }
  const edges = pageEdges(text.lines);
  cache.edges.set(pageNumber, edges);
  if (pageNumber > current) cache.ahead.set(pageNumber, text);
  return edges;
}

/**
 * Share of the page covered by painted images, from the operator list: the current
 * transformation matrix is tracked through save/restore, transforms and form XObjects,
 * and an image fills the unit square under it, so its area is |a*d - b*c|.
 */
async function imageCoverage(page: PDFPageProxy): Promise<{ images: number; share: number }> {
  const ops = await page.getOperatorList();
  type M = [number, number, number, number, number, number];
  const multiply = (m: M, n: ArrayLike<number>): M => [
    m[0] * n[0]! + m[2] * n[1]!,
    m[1] * n[0]! + m[3] * n[1]!,
    m[0] * n[2]! + m[2] * n[3]!,
    m[1] * n[2]! + m[3] * n[3]!,
    m[0] * n[4]! + m[2] * n[5]! + m[4],
    m[1] * n[4]! + m[3] * n[5]! + m[5],
  ];
  const area = (m: M): number => Math.abs(m[0] * m[3] - m[1] * m[2]);
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const stack: M[] = [];
  let images = 0;
  let covered = 0;
  for (let i = 0; i < ops.fnArray.length; i += 1) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i] as unknown[] | null;
    switch (fn) {
      case OPS.save:
        stack.push(ctm);
        break;
      case OPS.restore:
        ctm = stack.pop() ?? ctm;
        break;
      case OPS.transform:
        if (args && args.length >= 6) ctm = multiply(ctm, args as number[]);
        break;
      case OPS.paintFormXObjectBegin: {
        stack.push(ctm);
        const matrix = args?.[0] as ArrayLike<number> | null | undefined;
        if (matrix && matrix.length >= 6) ctm = multiply(ctm, matrix);
        break;
      }
      case OPS.paintFormXObjectEnd:
        ctm = stack.pop() ?? ctm;
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
        images += 1;
        covered += area(ctm);
        break;
      case OPS.paintImageXObjectRepeat: {
        const [, scaleX, scaleY, positions] = (args ?? []) as [unknown, number, number, ArrayLike<number>];
        const count = positions ? Math.floor(positions.length / 2) : 0;
        images += count;
        covered += count * Math.abs((scaleX ?? 0) * (scaleY ?? 0)) * area(ctm);
        break;
      }
      default:
        if (fn === OPS.paintInlineImageXObjectGroup || fn === OPS.paintImageMaskXObjectGroup) images += 1;
    }
  }
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = page.view;
  const pageArea = Math.abs((x1 - x0) * (y1 - y0));
  return { images, share: pageArea > 0 ? Math.min(1, covered / pageArea) : 0 };
}

export async function readPdfPage(doc: PDFDocumentProxy, pageNumber: number): Promise<PdfPageResult> {
  const cache = cacheFor(doc);
  const page = await doc.getPage(pageNumber);
  try {
    const own = cache.ahead.get(pageNumber) ?? (await extractText(page));
    cache.ahead.delete(pageNumber);
    if (!cache.edges.has(pageNumber)) cache.edges.set(pageNumber, pageEdges(own.lines));
    // Keep only what the next pages can still use.
    for (const key of cache.ahead.keys()) if (key < pageNumber || key > pageNumber + 2) cache.ahead.delete(key);
    for (const key of cache.edges.keys()) if (key < pageNumber - 2 || key > pageNumber + 2) cache.edges.delete(key);

    const neighbours: PageEdges[] = [];
    for (const n of [pageNumber - 2, pageNumber - 1, pageNumber + 1, pageNumber + 2]) {
      if (n < 1 || n > doc.numPages) continue;
      try {
        neighbours.push(await edgesOf(doc, cache, n, pageNumber));
      } catch {
        // A damaged neighbour only means less to compare with; it fails when read itself.
      }
    }
    const lines = dropRunningFurniture(own.lines, neighbours);
    const textChars = own.lines.reduce((sum, line) => sum + line.text.replace(/\s/g, '').length, 0);
    const { blocks, tableLines, prose } = linesToBlocks(lines, pageNumber, undefined, documentBodySize(cache));
    for (const line of prose) {
      const size = Math.round(line.size * 2) / 2;
      cache.sizes.set(size, (cache.sizes.get(size) ?? 0) + Math.min(line.text.length, 200));
    }

    let visionReason: VisionReason | null = null;
    if (textChars < 400) {
      // A scan: no text layer and an image, or an image over most of the page with only a
      // little text on top (a Bates number, a "CONFIDENTIAL" stamp, an OCR'd fragment).
      const { images, share } = await imageCoverage(page).catch(() => ({ images: 0, share: 0 }));
      if ((textChars < 20 && images > 0) || share >= 0.5) visionReason = 'scan';
    }
    if (visionReason === null) {
      const tableHeavy = lines.length >= 6 && tableLines / lines.length >= 0.5;
      // Sideways text is read in its own frame, but its layout is a guess: let vision read it.
      const sideways = own.rotated >= 20 && own.rotated / Math.max(1, own.total) >= 0.3;
      if (tableHeavy || sideways) visionReason = 'tables';
    }
    return { page: pageNumber, blocks, textChars, visionReason };
  } finally {
    page.cleanup();
  }
}

/** Renders one page to a JPEG about `width` pixels wide, for the vision model. */
export async function renderPdfPage(doc: PDFDocumentProxy, pageNumber: number, width = 1400): Promise<Buffer> {
  const page = await doc.getPage(pageNumber);
  try {
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(width / base.width, 2200 / base.height, 3);
    const viewport = page.getViewport({ scale });
    const factory = (doc as unknown as {
      canvasFactory: { create(w: number, h: number): { canvas: { encode(format: 'jpeg', quality: number): Promise<Buffer> }; context: unknown } };
    }).canvasFactory;
    const { canvas, context } = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvas, canvasContext: context, viewport } as unknown as Parameters<typeof page.render>[0]).promise;
    return await canvas.encode('jpeg', 82);
  } finally {
    page.cleanup();
  }
}

/**
 * Joins a table that continues from the end of one page onto the start of the next: same
 * column count, no caption of its own. Running headers and footers left between the two
 * parts (short paragraphs that recur, digits aside, on two or more pages) do not stop the
 * join; they stay where they were, after the joined table.
 */
export function mergeContinuedTables(blocks: Block[]): Block[] {
  const pagesByText = new Map<string, Set<number>>();
  for (const block of blocks) {
    if (block.type !== 'paragraph' || block.page === null || block.text.length > 120) continue;
    const key = furnitureKey(block.text);
    const pages = pagesByText.get(key) ?? new Set<number>();
    pages.add(block.page);
    pagesByText.set(key, pages);
  }
  const isFurniture = (block: Block | undefined): boolean =>
    block?.type === 'paragraph' &&
    block.page !== null &&
    block.text.length <= 120 &&
    (pagesByText.get(furnitureKey(block.text))?.size ?? 0) >= 2;

  const out: Block[] = [];
  for (const block of blocks) {
    if (block.type === 'table' && block.caption === null) {
      let k = out.length - 1;
      while (k >= 0 && out.length - 1 - k < 4 && isFurniture(out[k])) k -= 1;
      const previous = out[k];
      const between = out.slice(k + 1) as { page: number | null }[];
      if (
        previous?.type === 'table' &&
        previous.pageEnd !== null &&
        block.pageStart === previous.pageEnd + 1 &&
        block.header.length === previous.header.length &&
        block.source === previous.source &&
        between.every((p) => p.page === previous.pageEnd || p.page === block.pageStart)
      ) {
        const sameHeader = block.header.every((cell, i) => cell.toLowerCase() === previous.header[i]!.toLowerCase());
        const added = [...(sameHeader ? [] : [block.header]), ...block.rows];
        previous.rowPages ??= previous.rows.map(() => previous.pageStart);
        previous.rowPages.push(...added.map(() => block.pageStart));
        previous.rows.push(...added);
        previous.pageEnd = block.pageEnd;
        continue;
      }
    }
    out.push(block);
  }
  return out;
}
