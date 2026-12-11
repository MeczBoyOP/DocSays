/**
 * Builds small, valid PDFs for tests: text placed at exact positions (so tables have
 * real columns), image-only pages (like a scan), and an encrypted variant.
 */
export interface PdfText {
  x: number;
  y: number;
  text: string;
  size?: number;
  /** Turn the text 90 degrees anticlockwise (reads bottom to top, like a sideways table). */
  rotated?: boolean;
}

/**
 * A page of positioned text, an image-only page (like a scan), or a real JPEG. A text page
 * can also carry `background: true`: a grey image painted over the whole page first, as a
 * scanned page with a digital stamp on top has.
 */
export type PdfPage =
  | { texts: PdfText[]; background?: boolean }
  | { image: true }
  | { jpeg: Buffer; width: number; height: number };

function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

export function buildPdf(pages: PdfPage[], options: { encrypted?: boolean } = {}): Buffer {
  const objects: string[] = [];
  const add = (body: string): number => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const pageIds: number[] = [];
  for (const page of pages) {
    let content: string;
    let xobject = '';
    if ('jpeg' in page) {
      // A photographed or scanned page: one JPEG covering the page, no text layer.
      const image = add(
        `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n${page.jpeg.toString('latin1')}\nendstream`,
      );
      xobject = ` /XObject << /Im1 ${image} 0 R >>`;
      content = 'q 612 0 0 792 0 0 cm /Im1 Do Q';
    } else if ('image' in page) {
      // A 2x2 grey image stretched over the page: no text layer at all.
      content = 'q 500 0 0 700 50 50 cm BI /W 2 /H 2 /CS /G /BPC 8 ID \x80\x90\xa0\xb0 EI Q';
    } else {
      content = page.texts
        .map((t) =>
          t.rotated
            ? `BT /F1 ${t.size ?? 11} Tf 0 1 -1 0 ${t.x} ${t.y} Tm (${escapeText(t.text)}) Tj ET`
            : `BT /F1 ${t.size ?? 11} Tf ${t.x} ${t.y} Td (${escapeText(t.text)}) Tj ET`,
        )
        .join('\n');
      if (page.background) {
        content = `q 612 0 0 792 0 0 cm BI /W 2 /H 2 /CS /G /BPC 8 ID \x80\x90\xa0\xb0 EI Q\n${content}`;
      }
    }
    const stream = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Contents ${stream} 0 R /Resources << /Font << /F1 ${font} 0 R >>${xobject} >> >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  let encryptRef = '';
  if (options.encrypted) {
    // Standard security handler with a user password: the O/U values do not match an
    // empty password, so a reader must ask for one.
    const enc = add(
      `<< /Filter /Standard /V 1 /R 2 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> /P -44 >>`,
    );
    encryptRef = ` /Encrypt ${enc} 0 R /ID [<${'ab'.repeat(16)}> <${'ab'.repeat(16)}>]`;
  }

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R${encryptRef} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Lays out rows of cells at fixed column positions, top to bottom. */
export function tableTexts(
  rows: string[][],
  options: { top: number; columns: number[]; lineHeight?: number; size?: number },
): PdfText[] {
  const lineHeight = options.lineHeight ?? 16;
  // Empty strings leave a cell blank (as an empty PDF cell has no text at all).
  return rows.flatMap((row, r) =>
    row
      .map((cell, c) => ({ x: options.columns[c]!, y: options.top - r * lineHeight, text: cell, size: options.size }))
      .filter((t) => t.text !== ''),
  );
}

/** Lines of body text, top to bottom. */
export function lineTexts(lines: string[], options: { top: number; x?: number; size?: number; lineHeight?: number }): PdfText[] {
  const lineHeight = options.lineHeight ?? 14;
  return lines.map((text, i) => ({ x: options.x ?? 72, y: options.top - i * lineHeight, text, size: options.size }));
}
