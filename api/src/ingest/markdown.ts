/**
 * Markdown and plain text to blocks. Also reads the vision model's transcriptions, which
 * are Markdown with the page number and source supplied by the caller.
 */
import type { Block, BlockSource } from './types.js';

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const LIST_ITEM = /^\s*([-*+]|\d{1,3}[.)])\s+/;
const CAPTION = /^(\*\*|_)?(table|tab\.)\s*[\dIVX]+[.:)]?/i;

function splitRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);
  return body.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim());
}

export function parseMarkdown(
  input: string,
  options: { page?: number | null; source?: BlockSource; plainText?: boolean } = {},
): Block[] {
  const page = options.page ?? null;
  const source = options.source ?? 'file';
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let inFence = false;

  const flush = (): void => {
    if (paragraph.length === 0) return;
    // Lines of one paragraph join with spaces; list items keep their own lines.
    const text = paragraph
      .reduce((acc, line, i) => (i === 0 ? line.trim() : `${acc}${LIST_ITEM.test(line) ? '\n' : ' '}${line.trim()}`), '')
      .trim();
    if (text) blocks.push({ type: 'paragraph', text, page, source });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!options.plainText && /^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      paragraph.push(line);
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    if (!options.plainText) {
      const heading = HEADING.exec(line);
      if (heading) {
        flush();
        blocks.push({ type: 'heading', level: heading[1]!.length, text: heading[2]!.trim(), page, source });
        continue;
      }
      const next = lines[i + 1];
      if (line.includes('|') && next !== undefined && TABLE_SEPARATOR.test(next)) {
        // The paragraph line just before a table is its caption when it looks like one.
        let caption: string | null = null;
        const last = paragraph[paragraph.length - 1];
        const unwrap = (line: string): string => line.trim().replace(/^(\*\*|_)|(\*\*|_)$/g, '');
        if (last !== undefined && CAPTION.test(last.trim())) {
          caption = unwrap(last);
          paragraph.pop();
        }
        flush();
        // A caption separated from its table by a blank line is still its caption.
        const previous = blocks[blocks.length - 1];
        if (caption === null && previous?.type === 'paragraph' && previous.text.length <= 200 && CAPTION.test(previous.text)) {
          caption = unwrap(previous.text);
          blocks.pop();
        }
        const header = splitRow(line);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim() !== '') {
          const cells = splitRow(lines[i]!);
          // Pad or trim to the header's width so every row lines up.
          rows.push(header.map((_, c) => cells[c] ?? ''));
          i += 1;
        }
        i -= 1;
        blocks.push({ type: 'table', caption, header, rows, pageStart: page, pageEnd: page, source });
        continue;
      }
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}
