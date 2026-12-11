/**
 * Parsing and chunking, without the database: file detection, PDF text and table
 * recovery, Word and Markdown structure, and the chunker's rules for tables.
 */
import { describe, expect, it } from 'vitest';
import { chunkBlocks, embeddingText, splitLongText, type ChunkOptions } from '../src/ingest/chunk.js';
import { detectFileType } from '../src/ingest/detect.js';
import { parseDocx } from '../src/ingest/docx.js';
import { parseMarkdown } from '../src/ingest/markdown.js';
import { mergeContinuedTables, openPdf, readPdfPage } from '../src/ingest/pdf.js';
import type { Block, TableBlock } from '../src/ingest/types.js';
import { buildDocx } from './fixtures/docx.js';
import { buildPdf, lineTexts, tableTexts } from './fixtures/pdf.js';

const SMALL: ChunkOptions = { targetChars: 300, maxChars: 450, overlapChars: 80, tableTargetChars: 260 };

function bigTable(rows: number): TableBlock {
  return {
    type: 'table',
    caption: 'Table 4: Revenue by region',
    header: ['Region', 'Revenue (EUR m)', 'Growth'],
    rows: Array.from({ length: rows }, (_, i) => [`Region ${i + 1}`, `${(i + 1) * 1.5}`, `${i}%`]),
    pageStart: 3,
    pageEnd: 3,
    source: 'file',
  };
}

describe('table chunking', () => {
  it('repeats the caption and header row in every chunk of a long table', () => {
    const chunks = chunkBlocks([bigTable(40)], SMALL);
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) {
      expect(chunk.kind).toBe('table');
      const lines = chunk.content.split('\n');
      expect(lines[0]).toMatch(/^Table 4: Revenue by region/);
      expect(lines[1]).toBe('| Region | Revenue (EUR m) | Growth |');
      expect(lines[2]).toBe('| --- | --- | --- |');
    }
    expect(chunks[1]!.content.split('\n')[0]).toBe('Table 4: Revenue by region (continued)');
  });

  it('never splits a row, and keeps every row exactly once', () => {
    const table = bigTable(40);
    const chunks = chunkBlocks([table], SMALL);
    const bodyRows = chunks.flatMap((chunk) => chunk.content.split('\n').slice(3));
    expect(bodyRows).toEqual(table.rows.map((row) => `| ${row.join(' | ')} |`));
  });

  it('keeps a row longer than the target whole, in its own chunk', () => {
    const table: TableBlock = { ...bigTable(3), rows: [['a', 'b', 'c'], ['long', 'x'.repeat(500), 'y'], ['d', 'e', 'f']] };
    const chunks = chunkBlocks([table], SMALL);
    const withLong = chunks.find((chunk) => chunk.content.includes('x'.repeat(500)));
    expect(withLong).toBeDefined();
    expect(withLong!.content).toContain(`| long | ${'x'.repeat(500)} | y |`);
  });

  it('records the pages each piece of a multi-page table came from', () => {
    const page3 = bigTable(10);
    const page4: TableBlock = { ...bigTable(10), caption: null, pageStart: 4, pageEnd: 4 };
    const merged = mergeContinuedTables([page3, page4]);
    expect(merged).toHaveLength(1);
    const table = merged[0] as TableBlock;
    expect(table.rows).toHaveLength(20); // the repeated header on page 4 is dropped
    expect([table.pageStart, table.pageEnd]).toEqual([3, 4]);
    const chunks = chunkBlocks(merged, SMALL);
    expect(chunks[0]!.pageStart).toBe(3);
    expect(chunks[chunks.length - 1]!.pageEnd).toBe(4);
  });

  it('escapes pipes inside cells so a cell cannot break the table', () => {
    const table: TableBlock = { ...bigTable(1), rows: [['A|B', 'line\nbreak', 'ok']] };
    const [chunk] = chunkBlocks([table], SMALL);
    expect(chunk!.content).toContain('| A\\|B | line break | ok |');
  });
});

describe('text chunking', () => {
  const para = (text: string, page: number | null = 1): Block => ({ type: 'paragraph', text, page, source: 'file' });

  it('starts a new chunk at each heading and records the heading path', () => {
    const chunks = chunkBlocks(
      [
        { type: 'heading', level: 1, text: 'Annual report', page: 1, source: 'file' },
        { type: 'heading', level: 2, text: 'Revenue', page: 1, source: 'file' },
        para('Revenue grew by 12 percent.'),
        { type: 'heading', level: 2, text: 'Costs', page: 2, source: 'file' },
        para('Costs fell.', 2),
      ],
      SMALL,
    );
    // Heading text opens the chunk's content, so it can be searched and quoted too.
    expect(chunks.map((c) => [c.section, c.content, c.pageStart])).toEqual([
      ['Annual report > Revenue', 'Annual report\n\nRevenue\n\nRevenue grew by 12 percent.', 1],
      ['Annual report > Costs', 'Costs\n\nCosts fell.', 2],
    ]);
  });

  it('keeps the text of back-to-back headings at the same level in chunk content', () => {
    const chunks = chunkBlocks(
      [
        { type: 'heading', level: 2, text: 'Revenue recognition', page: 1, source: 'file' },
        { type: 'heading', level: 2, text: 'Costs', page: 1, source: 'file' },
        para('Costs fell.'),
        { type: 'heading', level: 2, text: 'Closing remarks', page: 1, source: 'file' },
      ],
      SMALL,
    );
    const all = chunks.map((c) => c.content).join('\n');
    expect(all).toContain('Revenue recognition');
    expect(all).toContain('Closing remarks');
    expect(chunks[0]!.section).toBe('Costs');
  });

  it('never lets a text chunk pass maxChars, even after the overlap', () => {
    const sentences = (n: number, tag: string): string =>
      Array.from({ length: n }, (_, i) => `This is ${tag} sentence number ${i} of the report.`).join(' ');
    const p1 = sentences(22, 'first'); // ~1100 characters
    const p2 = sentences(35, 'second'); // ~1750: under maxChars, so it is not split
    const p3 = sentences(7, 'third');
    expect(p2.length).toBeGreaterThan(1700);
    expect(p2.length).toBeLessThanOrEqual(1800);
    const chunks = chunkBlocks([para(p1), para(p2), para(p3)]);
    for (const chunk of chunks) expect(chunk.content.length).toBeLessThanOrEqual(1800);
    for (const text of [p1, p2, p3]) expect(chunks.some((c) => c.content.includes(text))).toBe(true);
  });

  it('chunks a huge header-only table as text within maxChars', () => {
    const long = Array.from({ length: 120 }, (_, i) => `Clause ${i} applies to every member of staff.`).join(' ');
    const table: TableBlock = { ...bigTable(0), caption: null, header: [long] };
    const chunks = chunkBlocks([table], SMALL);
    expect(chunks.length).toBeGreaterThan(5);
    for (const chunk of chunks) expect(chunk.content.length).toBeLessThanOrEqual(SMALL.maxChars);
  });

  it('packs paragraphs to the target size with a small overlap', () => {
    const sentences = Array.from({ length: 30 }, (_, i) => `Sentence number ${i + 1} is here.`);
    const chunks = chunkBlocks(sentences.map((s, i) => para(s, Math.floor(i / 10) + 1)), SMALL);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) expect(chunk.content.length).toBeLessThanOrEqual(SMALL.maxChars);
    // The start of each later chunk repeats the end of the previous one.
    const lastOfFirst = chunks[0]!.content.split('\n\n').pop()!;
    expect(chunks[1]!.content.startsWith(lastOfFirst)).toBe(true);
    // Every sentence is somewhere.
    for (const s of sentences) expect(chunks.some((c) => c.content.includes(s))).toBe(true);
  });

  it('splits one huge paragraph at sentence ends', () => {
    const long = Array.from({ length: 50 }, (_, i) => `This is sentence ${i}.`).join(' ');
    const pieces = splitLongText(long, 200);
    expect(pieces.join(' ')).toBe(long);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(200);
      expect(piece).toMatch(/\.$/);
    }
  });

  it('puts the title and section in front of the text that gets embedded', () => {
    expect(embeddingText('Q3 report.pdf', { section: 'Revenue', content: 'Up 4%.' })).toBe('Q3 report.pdf\nRevenue\n\nUp 4%.');
  });
});

describe('Markdown', () => {
  it('reads headings, paragraphs, tables and captions', () => {
    const blocks = parseMarkdown(
      [
        '# Pricing',
        '',
        'Our plans are below.',
        '',
        'Table 1: Plans',
        '| Plan | Price |',
        '|------|------:|',
        '| Basic | 10 |',
        '| Pro | 25 | extra |',
        '',
        'Prices exclude tax.',
      ].join('\n'),
    );
    expect(blocks).toEqual([
      { type: 'heading', level: 1, text: 'Pricing', page: null, source: 'file' },
      { type: 'paragraph', text: 'Our plans are below.', page: null, source: 'file' },
      {
        type: 'table',
        caption: 'Table 1: Plans',
        header: ['Plan', 'Price'],
        rows: [
          ['Basic', '10'],
          ['Pro', '25'],
        ],
        pageStart: null,
        pageEnd: null,
        source: 'file',
      },
      { type: 'paragraph', text: 'Prices exclude tax.', page: null, source: 'file' },
    ]);
  });

  it('finds a caption separated from its table by a blank line (as vision output often is)', () => {
    const blocks = parseMarkdown('Stock levels counted today.\n\n**Table 5: Stock by warehouse**\n\n| Warehouse | Pallets |\n|---|---|\n| Hamburg | 980 |', {
      page: 4,
      source: 'vision',
    });
    expect(blocks).toEqual([
      { type: 'paragraph', text: 'Stock levels counted today.', page: 4, source: 'vision' },
      {
        type: 'table',
        caption: 'Table 5: Stock by warehouse',
        header: ['Warehouse', 'Pallets'],
        rows: [['Hamburg', '980']],
        pageStart: 4,
        pageEnd: 4,
        source: 'vision',
      },
    ]);
  });

  it('treats plain text as paragraphs only', () => {
    const blocks = parseMarkdown('# not a heading\nstill the same paragraph\n\nsecond', { plainText: true });
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'paragraph']);
  });
});

describe('PDF', () => {
  const tablePdf = buildPdf([
    {
      texts: [
        { x: 72, y: 730, text: 'Quarterly Results', size: 20 },
        ...lineTexts(['Revenue grew in every region this quarter.', 'The table below shows the details.'], { top: 700 }),
        { x: 72, y: 650, text: 'Table 2: Revenue by region' },
        ...tableTexts(
          [
            ['Region', 'Revenue', 'Growth'],
            ['North', '4.2', '12%'],
            ['South', '3.1', '8%'],
            ['East', '2.7', '5%'],
          ],
          { top: 630, columns: [72, 250, 400] },
        ),
        ...lineTexts(['Figures are in millions of euros.'], { top: 540 }),
        { x: 300, y: 40, text: '1' },
      ],
    },
  ]);

  it('recovers headings, paragraphs and a table with its caption', async () => {
    const doc = await openPdf(tablePdf);
    const page = await readPdfPage(doc, 1);
    await doc.loadingTask.destroy();
    expect(page.blocks).toEqual([
      { type: 'heading', level: 1, text: 'Quarterly Results', page: 1, source: 'file' },
      {
        type: 'paragraph',
        text: 'Revenue grew in every region this quarter. The table below shows the details.',
        page: 1,
        source: 'file',
      },
      {
        type: 'table',
        caption: 'Table 2: Revenue by region',
        header: ['Region', 'Revenue', 'Growth'],
        rows: [
          ['North', '4.2', '12%'],
          ['South', '3.1', '8%'],
          ['East', '2.7', '5%'],
        ],
        pageStart: 1,
        pageEnd: 1,
        source: 'file',
      },
      { type: 'paragraph', text: 'Figures are in millions of euros.', page: 1, source: 'file' },
    ]);
  });

  it('flags a page with no text layer as a scan, and a table-heavy page for vision', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => [`Item ${i}`, `${i * 3}`, `${i}%`]);
    const doc = await openPdf(
      buildPdf([{ image: true }, { texts: tableTexts([['Item', 'Qty', 'Share'], ...rows], { top: 700, columns: [72, 250, 400] }) }]),
    );
    const scan = await readPdfPage(doc, 1);
    const tables = await readPdfPage(doc, 2);
    await doc.loadingTask.destroy();
    expect(scan.visionReason).toBe('scan');
    expect(scan.blocks).toEqual([]);
    expect(tables.visionReason).toBe('tables');
  });

  it('rejects encrypted and damaged PDFs with a clear reason', async () => {
    await expect(openPdf(buildPdf([{ texts: [] }], { encrypted: true }))).rejects.toThrow('password-protected');
    await expect(openPdf(Buffer.from('%PDF-1.7\nthis is not really a pdf'))).rejects.toThrow(/damaged|could not be opened/);
  });
});

describe('Word', () => {
  it('keeps headings, paragraphs and tables, with the caption', async () => {
    const blocks = await parseDocx(
      buildDocx([
        { heading: 'Staff handbook' },
        { paragraph: 'Leave rules are below.' },
        { paragraph: 'Table 3: Leave days' },
        { table: [['Grade', 'Days'], ['A', '25'], ['B', '28']] },
      ]),
    );
    expect(blocks).toEqual([
      { type: 'heading', level: 1, text: 'Staff handbook', page: null, source: 'file' },
      { type: 'paragraph', text: 'Leave rules are below.', page: null, source: 'file' },
      {
        type: 'table',
        caption: 'Table 3: Leave days',
        header: ['Grade', 'Days'],
        rows: [
          ['A', '25'],
          ['B', '28'],
        ],
        pageStart: null,
        pageEnd: null,
        source: 'file',
      },
    ]);
  });
});

async function readPages(pdf: Buffer): Promise<Awaited<ReturnType<typeof readPdfPage>>[]> {
  const doc = await openPdf(pdf);
  try {
    const pages = [];
    for (let n = 1; n <= doc.numPages; n += 1) pages.push(await readPdfPage(doc, n));
    return pages;
  } finally {
    await doc.loadingTask.destroy();
  }
}

const tablesOf = (blocks: Block[]): TableBlock[] => blocks.filter((b): b is TableBlock => b.type === 'table');

describe('PDF layout', () => {
  it('keeps body lines above a page of smaller table text as body text, not headings', async () => {
    const rows = Array.from({ length: 26 }, (_, i) => [`Segment ${i + 1}`, `${(i + 1) * 10}`, `${i}%`]);
    const [page] = await readPages(
      buildPdf([
        {
          texts: [
            ...lineTexts(
              ['The board approved a dividend of 12 cents per share in March.', 'Net revenue rose to 4.2 billion in the year.'],
              { top: 740, size: 10 },
            ),
            ...tableTexts([['Segment', 'Revenue', 'Share'], ...rows], { top: 690, columns: [72, 250, 400], size: 8, lineHeight: 12 }),
          ],
        },
      ]),
    );
    expect(page!.blocks.filter((b) => b.type === 'heading')).toEqual([]);
    const chunks = chunkBlocks(page!.blocks);
    expect(chunks.some((c) => c.content.includes('The board approved a dividend of 12 cents per share in March.'))).toBe(true);
  });

  it('reads a heading that wraps onto two lines as one heading, and keeps its text in the chunk', async () => {
    const [page] = await readPages(
      buildPdf([
        {
          texts: [
            ...lineTexts(['3.2 Revenue recognition for long-term', 'service contracts with customers'], { top: 740, size: 16, lineHeight: 19 }),
            ...lineTexts(
              [
                'Revenue from service contracts is recognised over the term of the contract.',
                'Payments received in advance are held as contract liabilities until earned.',
                'The company reviews each contract for separate performance obligations.',
              ],
              { top: 700, size: 10, lineHeight: 12 },
            ),
          ],
        },
      ]),
    );
    const headings = page!.blocks.filter((b) => b.type === 'heading');
    expect(headings).toEqual([
      { type: 'heading', level: 2, text: '3.2 Revenue recognition for long-term service contracts with customers', page: 1, source: 'file' },
    ]);
    const [chunk] = chunkBlocks(page!.blocks);
    expect(chunk!.content).toContain('3.2 Revenue recognition for long-term service contracts with customers');
  });

  it('keeps a one-cell group label row inside its table, under the real header', async () => {
    const [page] = await readPages(
      buildPdf([
        {
          texts: tableTexts(
            [
              ['Line item', 'FY2024', 'FY2023'],
              ['Revenue', '900', '850'],
              ['Cost of sales', '400', '380'],
              ['Operating expenses'],
              ['Marketing', '50', '45'],
              ['Research', '70', '66'],
              ['Admin', '30', '29'],
            ],
            { top: 700, columns: [72, 250, 400] },
          ),
        },
      ]),
    );
    const tables = tablesOf(page!.blocks);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.header).toEqual(['Line item', 'FY2024', 'FY2023']);
    expect(tables[0]!.rows).toEqual([
      ['Revenue', '900', '850'],
      ['Cost of sales', '400', '380'],
      ['Operating expenses', '', ''],
      ['Marketing', '50', '45'],
      ['Research', '70', '66'],
      ['Admin', '30', '29'],
    ]);
  });

  it('drops running headers and footers, and joins a table continued on the next page', async () => {
    const furniture = (n: number) => [
      { x: 72, y: 760, text: 'Acme Corp Annual Report 2024' },
      { x: 72, y: 40, text: 'Acme Corp - Confidential' },
      { x: 500, y: 40, text: `Page ${n}` },
    ];
    const pages = await readPages(
      buildPdf([
        {
          texts: [
            ...furniture(1),
            ...lineTexts(['Segment results for the year are shown below.'], { top: 700 }),
            ...tableTexts(
              [['Segment', 'FY2024', 'FY2023'], ...[1, 2, 3, 4, 5].map((i) => [`Seg${i}`, `${i * 10}`, `${i * 10 + 1}`])],
              { top: 660, columns: [72, 250, 400] },
            ),
          ],
        },
        {
          texts: [
            ...furniture(2),
            ...tableTexts([6, 7, 8, 9].map((i) => [`Seg${i}`, `${i * 10}`, `${i * 10 + 1}`]), { top: 720, columns: [72, 250, 400] }),
            ...lineTexts(['All segments grew in the year.'], { top: 600 }),
          ],
        },
      ]),
    );
    const blocks = mergeContinuedTables(pages.flatMap((p) => p.blocks));
    expect(blocks.some((b) => b.type !== 'table' && b.text.includes('Acme Corp'))).toBe(false);
    const tables = tablesOf(blocks);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.header).toEqual(['Segment', 'FY2024', 'FY2023']);
    expect(tables[0]!.rows.map((r) => r[0])).toEqual(['Seg1', 'Seg2', 'Seg3', 'Seg4', 'Seg5', 'Seg6', 'Seg7', 'Seg8', 'Seg9']);
    expect([tables[0]!.pageStart, tables[0]!.pageEnd]).toEqual([1, 2]);
  });

  it('joins a continued table across repeated header and footer paragraphs', () => {
    const para = (text: string, page: number): Block => ({ type: 'paragraph', text, page, source: 'file' });
    const part1: TableBlock = { ...bigTable(3), caption: null, pageStart: 1, pageEnd: 1 };
    const part2: TableBlock = { ...bigTable(2), caption: null, header: ['Region 9', '13.5', '8%'], pageStart: 2, pageEnd: 2 };
    const merged = mergeContinuedTables([
      para('Acme Corp Annual Report 2024', 1),
      part1,
      para('Acme Corp - Confidential', 1),
      para('Acme Corp Annual Report 2024', 2),
      part2,
      para('Acme Corp - Confidential', 2),
    ]);
    const tables = tablesOf(merged);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.header).toEqual(['Region', 'Revenue (EUR m)', 'Growth']);
    expect(tables[0]!.rows).toHaveLength(6); // 3 + the page-2 "header" (a data row) + 2
    expect(merged.filter((b) => b.type === 'paragraph')).toHaveLength(4); // nothing is lost
  });

  it('merges a cell that wraps onto a second line into its row, header rows included', async () => {
    const at = (y: number, cells: [number, string][]) => cells.map(([x, text]) => ({ x, y, text }));
    const [page] = await readPages(
      buildPdf([
        {
          texts: [
            ...at(700, [[72, 'Item'], [250, 'Amount'], [400, 'Review']]),
            ...at(684, [[250, '(EUR)'], [400, 'status']]),
            ...at(668, [[72, 'Alpha'], [250, '1'], [400, 'ok']]),
            ...at(652, [[72, 'Beta long name that'], [250, '2'], [400, 'needs']]),
            ...at(641, [[72, 'wraps'], [400, 'review']]),
            ...at(625, [[72, 'Gamma'], [250, '3'], [400, 'ok']]),
            ...at(609, [[72, 'Delta'], [250, '4'], [400, 'ok']]),
          ],
        },
      ]),
    );
    const tables = tablesOf(page!.blocks);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.header).toEqual(['Item', 'Amount (EUR)', 'Review status']);
    expect(tables[0]!.rows).toEqual([
      ['Alpha', '1', 'ok'],
      ['Beta long name that wraps', '2', 'needs review'],
      ['Gamma', '3', 'ok'],
      ['Delta', '4', 'ok'],
    ]);
  });

  it('sends a page of sideways (rotated) text to vision', async () => {
    const rows = [['Region', 'Sales', 'Growth'], ...Array.from({ length: 8 }, (_, i) => [`Region${i}`, `${100 + i}`, `${i}%`])];
    const texts = rows.flatMap((row, r) => row.map((text, c) => ({ x: 100 + r * 16, y: 100 + c * 150, text, rotated: true })));
    const [page] = await readPages(buildPdf([{ texts }]));
    expect(page!.visionReason).toBe('tables');
  });

  it('flags a scanned page with a short digital stamp as a scan', async () => {
    const [scan, plain] = await readPages(
      buildPdf([
        { texts: [{ x: 72, y: 770, text: 'ACME-PROD-0000123 CONFIDENTIAL' }], background: true },
        { texts: [{ x: 72, y: 770, text: 'ACME-PROD-0000124 CONFIDENTIAL' }, { x: 72, y: 700, text: 'A short page.' }] },
      ]),
    );
    expect(scan!.visionReason).toBe('scan');
    expect(plain!.visionReason).toBe(null);
  });
});

describe('Word structure', () => {
  it('puts every value of a table with merged cells under its real column header', async () => {
    const blocks = await parseDocx(
      buildDocx([
        {
          table: [
            ['Region', 'Product', 'Sales'],
            [{ text: 'North', vMerge: 'restart' }, 'Widgets', '100'],
            [{ vMerge: 'continue' }, 'Gadgets', '200'],
            [{ text: 'Operating expenses', gridSpan: 3 }],
            ['South', { text: 'All products', gridSpan: 2 }],
          ],
        },
      ]),
    );
    expect(blocks).toEqual([
      {
        type: 'table',
        caption: null,
        header: ['Region', 'Product', 'Sales'],
        rows: [
          ['North', 'Widgets', '100'],
          ['North', 'Gadgets', '200'],
          ['Operating expenses', '', ''],
          ['South', 'All products', 'All products'],
        ],
        pageStart: null,
        pageEnd: null,
        source: 'file',
      },
    ]);
  });

  it('lists nested items once, indented, without gluing words together', async () => {
    const blocks = await parseDocx(
      buildDocx([
        {
          list: [{ text: 'Parent item' }, { text: 'Child one', level: 1 }, { text: 'Child two', level: 1 }, { text: 'Second parent' }],
        },
      ]),
    );
    expect(blocks).toEqual([
      { type: 'paragraph', text: '- Parent item\n  - Child one\n  - Child two\n- Second parent', page: null, source: 'file' },
    ]);
  });

  it('reads a layout table (one cell holding the body) as paragraphs, not a table', async () => {
    const body = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} of the policy says something about leave and pay.`);
    const blocks = await parseDocx(buildDocx([{ heading: 'Policy' }, { table: [[{ paragraphs: body }]] }]));
    expect(blocks.map((b) => b.type)).toEqual(['heading', ...body.map(() => 'paragraph')]);
    const chunks = chunkBlocks(blocks, SMALL);
    for (const chunk of chunks) expect(chunk.content.length).toBeLessThanOrEqual(SMALL.maxChars);
  });
});

describe('file type detection', () => {
  it('trusts the bytes, not the name', () => {
    expect(detectFileType(buildPdf([{ texts: [] }]), 'report.txt')).toEqual({ ok: true, type: 'pdf' });
    expect(detectFileType(buildDocx([{ paragraph: 'x' }]), 'notes.pdf')).toEqual({ ok: true, type: 'docx' });
    expect(detectFileType(Buffer.from('plain words'), 'fake.pdf')).toEqual({ ok: false, unsupported: true });
    expect(detectFileType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]), 'image.png')).toEqual({ ok: false, unsupported: true });
  });

  it('accepts UTF-8 text and Markdown by extension, and rejects other encodings', () => {
    expect(detectFileType(Buffer.from('# Hi\n'), 'readme.md')).toEqual({ ok: true, type: 'md' });
    expect(detectFileType(Buffer.from('hello'), 'notes.txt')).toEqual({ ok: true, type: 'txt' });
    const utf16 = Buffer.from('﻿hello', 'utf16le');
    expect(detectFileType(utf16, 'notes.txt')).toMatchObject({ ok: false, message: expect.stringContaining('UTF-8') });
  });

  it('explains password-protected or old-format Word files', () => {
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    expect(detectFileType(ole, 'contract.docx')).toMatchObject({ ok: false, message: expect.stringContaining('password') });
  });
});
