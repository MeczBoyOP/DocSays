/**
 * Word (.docx) to blocks, through mammoth's semantic HTML: headings, paragraphs, lists and
 * tables keep their structure. Word files have no fixed pages, so blocks carry no page.
 */
import { parseDocument } from 'htmlparser2';
import mammoth from 'mammoth';
import { assertSafeDocx } from './detect.js';
import type { Block } from './types.js';
import { IngestError } from './types.js';

type Node = ReturnType<typeof parseDocument>['children'][number];
type Element = Extract<Node, { name: string; children: unknown }>;

const CAPTION = /^(table|tab\.)\s*[\dIVX]+[.:)]?/i;
/** Elements whose text is a separate unit: their text is joined to the next with a space. */
const BLOCK_ELEMENTS = new Set([
  'p', 'div', 'li', 'ul', 'ol', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'br',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote',
]);
/** No real table is wider than this; a larger colspan is damage, not layout. */
const MAX_SPAN = 64;
const MAX_ROWSPAN = 10_000;

function isElement(node: Node): node is Element {
  return 'name' in node && 'children' in node;
}

function children(node: Element, ...names: string[]): Element[] {
  return node.children.filter(isElement).filter((child) => names.includes(child.name));
}

/** The text of some nodes, with block elements (paragraphs, list items, cells) kept apart. */
function textOf(nodes: Node[]): string {
  const out: string[] = [];
  const walk = (list: Node[]): void => {
    for (const node of list) {
      if (node.type === 'text' && 'data' in node) {
        out.push(node.data);
      } else if (isElement(node)) {
        const block = BLOCK_ELEMENTS.has(node.name);
        if (block) out.push(' ');
        walk(node.children);
        if (block) out.push(' ');
      }
    }
  };
  walk(nodes);
  return out.join('').replace(/\s+/g, ' ').trim();
}

function text(node: Element): string {
  return textOf(node.children);
}

/** The rows of a table (not of tables nested in its cells), in order. */
function tableRowElements(table: Element): Element[] {
  return table.children.filter(isElement).flatMap((child) => {
    if (child.name === 'tr') return [child];
    if (child.name === 'thead' || child.name === 'tbody' || child.name === 'tfoot') return children(child, 'tr');
    return [];
  });
}

function span(cell: Element, name: 'colspan' | 'rowspan', max: number): number {
  const value = Number.parseInt(cell.attribs[name] ?? '', 10);
  return Number.isFinite(value) && value > 1 ? Math.min(value, max) : 1;
}

/**
 * Lays a table out on its real grid. Word's merged cells arrive from mammoth as one cell
 * with rowspan/colspan, and the cells they cover are simply missing; read in order, every
 * later cell in the row would slide left under the wrong column header.
 *
 * A merged value is repeated into every slot it covers rather than left blank: each row is
 * rendered and quoted on its own (and may land in a different chunk from the row that
 * holds the merged cell), so a blank would leave e.g. "Gadgets | 200" with no region at
 * all. The repeated text is still exactly what the document says. One exception: a body
 * cell that spans the whole width (a group label such as "Operating expenses") is kept
 * once, in the first column, since repeating it in every column only adds noise.
 */
function tableGrid(table: Element): { grid: string[][]; cells: Element[][] } {
  const rows = tableRowElements(table);
  const grid: string[][] = [];
  const cells: Element[][] = [];
  // Values still covering slots in later rows: column -> { text, rows left }.
  const carry = new Map<number, { text: string; left: number }>();
  const placed: { row: number; col: number; colspan: number; text: string }[] = [];
  rows.forEach((tr, r) => {
    const row: string[] = [];
    const takeCarried = (col: number): boolean => {
      const held = carry.get(col);
      if (!held || held.left <= 0) return false;
      row[col] = held.text;
      held.left -= 1;
      if (held.left === 0) carry.delete(col);
      return true;
    };
    let col = 0;
    const rowCells = children(tr, 'td', 'th');
    for (const cell of rowCells) {
      while (takeCarried(col)) col += 1;
      const value = text(cell);
      const colspan = span(cell, 'colspan', MAX_SPAN);
      const rowspan = span(cell, 'rowspan', MAX_ROWSPAN);
      placed.push({ row: r, col, colspan, text: value });
      for (let k = 0; k < colspan; k += 1) {
        row[col + k] = value;
        if (rowspan > 1) carry.set(col + k, { text: value, left: rowspan - 1 });
      }
      col += colspan;
    }
    // Merged cells continuing down the columns after the last cell of this row.
    for (const c of [...carry.keys()].sort((a, b) => a - b)) if (c >= col) takeCarried(c);
    grid.push(row);
    cells.push(rowCells);
  });
  const width = Math.max(0, ...grid.map((row) => row.length));
  const filled = grid.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? ''));
  // A body cell across the whole width is a label: keep it once.
  for (const cell of placed) {
    if (cell.row > 0 && cell.colspan >= width && width > 1) {
      for (let c = 1; c < width; c += 1) if (filled[cell.row]![c] === cell.text) filled[cell.row]![c] = '';
    }
  }
  return { grid: filled, cells };
}

/** One "- item" line per list item, nested items indented under their parent. */
function listLines(list: Element, depth: number, out: string[]): void {
  for (const li of children(list, 'li')) {
    const own = li.children.filter((child) => !(isElement(child) && (child.name === 'ul' || child.name === 'ol')));
    const value = textOf(own);
    if (value) out.push(`${'  '.repeat(depth)}- ${value}`);
    for (const nested of children(li, 'ul', 'ol')) listLines(nested, depth + 1, out);
  }
}

export async function parseDocx(bytes: Buffer): Promise<Block[]> {
  assertSafeDocx(bytes);
  let html: string;
  try {
    const result = await mammoth.convertToHtml(
      { buffer: bytes },
      {
        // Never follow links to files outside the document, and drop images entirely.
        externalFileAccess: false,
        convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
        ignoreEmptyParagraphs: true,
      },
    );
    html = result.value;
  } catch {
    throw new IngestError('This Word file is damaged and cannot be read.');
  }

  const blocks: Block[] = [];
  const visit = (nodes: Node[]): void => {
    for (const node of nodes) {
      if (!isElement(node)) continue;
      const heading = /^h([1-6])$/.exec(node.name);
      if (heading) {
        const value = text(node);
        if (value) blocks.push({ type: 'heading', level: Number(heading[1]), text: value, page: null, source: 'file' });
      } else if (node.name === 'p') {
        const value = text(node);
        if (value) blocks.push({ type: 'paragraph', text: value, page: null, source: 'file' });
      } else if (node.name === 'ul' || node.name === 'ol') {
        const items: string[] = [];
        listLines(node, 0, items);
        if (items.length) blocks.push({ type: 'paragraph', text: items.join('\n'), page: null, source: 'file' });
      } else if (node.name === 'table') {
        const { grid, cells } = tableGrid(node);
        const rows = grid.filter((row) => row.some((cell) => cell !== ''));
        if (rows.length === 0) continue;
        const width = rows[0]!.length;
        // A layout table (one column, or a single row of body text) is the page's
        // structure, not data: read what is inside its cells as ordinary blocks.
        const layout = width === 1 || (rows.length === 1 && rows[0]!.some((cell) => cell.length > 200));
        if (layout) {
          for (const rowCells of cells) for (const cell of rowCells) visit(cell.children);
          continue;
        }
        const [header, ...body] = rows;
        // A short paragraph right before the table that names it is its caption.
        let caption: string | null = null;
        const previous = blocks[blocks.length - 1];
        if (previous?.type === 'paragraph' && previous.text.length <= 200 && CAPTION.test(previous.text)) {
          caption = previous.text;
          blocks.pop();
        }
        blocks.push({ type: 'table', caption, header: header!, rows: body, pageStart: null, pageEnd: null, source: 'file' });
      } else {
        visit(node.children);
      }
    }
  };
  visit(parseDocument(html).children);
  return blocks;
}
