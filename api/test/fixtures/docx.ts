/** Builds a minimal valid .docx (an uncompressed zip) with headings, paragraphs, lists and tables. */
import { crc32 } from 'node:zlib';

/**
 * A table cell: plain text, or a cell with several paragraphs and Word's merge markers
 * (gridSpan: spans columns; vMerge 'restart' starts a vertical merge, 'continue' is a cell
 * it covers, which Word writes empty).
 */
export type DocxCell = string | { text?: string; paragraphs?: string[]; gridSpan?: number; vMerge?: 'restart' | 'continue' };

export type DocxPart =
  | { heading: string; level?: number }
  | { paragraph: string }
  | { table: DocxCell[][] }
  /** A bulleted (or numbered) list; level 1 nests under the item before it. */
  | { list: { text: string; level?: number }[]; ordered?: boolean };

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function paragraph(text: string, style?: string): string {
  const props = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : '';
  return `<w:p>${props}<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function listItem(text: string, level: number, numId: number): string {
  return `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function cellXml(cell: DocxCell): string {
  if (typeof cell === 'string') return `<w:tc>${paragraph(cell)}</w:tc>`;
  const props = [
    cell.gridSpan ? `<w:gridSpan w:val="${cell.gridSpan}"/>` : '',
    cell.vMerge === 'restart' ? '<w:vMerge w:val="restart"/>' : cell.vMerge === 'continue' ? '<w:vMerge/>' : '',
  ].join('');
  const paragraphs = cell.paragraphs ?? [cell.text ?? ''];
  return `<w:tc>${props ? `<w:tcPr>${props}</w:tcPr>` : ''}${paragraphs.map((p) => paragraph(p)).join('')}</w:tc>`;
}

function documentXml(parts: DocxPart[]): string {
  const body = parts
    .map((part) => {
      if ('heading' in part) return paragraph(part.heading, `Heading${part.level ?? 1}`);
      if ('paragraph' in part) return paragraph(part.paragraph);
      if ('list' in part) return part.list.map((item) => listItem(item.text, item.level ?? 0, part.ordered ? 2 : 1)).join('');
      const rows = part.table.map((row) => `<w:tr>${row.map(cellXml).join('')}</w:tr>`).join('');
      return `<w:tbl>${rows}</w:tbl>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
${[1, 2, 3]
  .map(
    (n) =>
      `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/></w:style>`,
  )
  .join('\n')}
</w:styles>`;

// numId 1: bullets, numId 2: numbers; three levels each.
const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
${[0, 1]
  .map(
    (id) =>
      `<w:abstractNum w:abstractNumId="${id}">${[0, 1, 2]
        .map((level) => `<w:lvl w:ilvl="${level}"><w:numFmt w:val="${id === 0 ? 'bullet' : 'decimal'}"/></w:lvl>`)
        .join('')}</w:abstractNum>`,
  )
  .join('\n')}
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

export function buildDocx(parts: DocxPart[]): Buffer {
  const files: [string, string][] = [
    [
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
    ],
    [
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    ],
    [
      'word/_rels/document.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    ],
    ['word/styles.xml', STYLES],
    ['word/document.xml', documentXml(parts)],
  ];
  // Only documents with lists carry a numbering part, so other fixtures stay as they were.
  if (parts.some((part) => 'list' in part)) files.push(['word/numbering.xml', NUMBERING]);

  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content, 'utf8');
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
