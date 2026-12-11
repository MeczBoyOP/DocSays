/**
 * The parsing sandbox (brief point 5: documents are written by other people). A hostile
 * file may only hurt the child process that parses it, never the API serving everyone.
 */
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { assertSafeDocx } from '../src/ingest/detect.js';
import { ProcessParser } from '../src/ingest/sandbox.js';
import { IngestError } from '../src/ingest/types.js';
import { buildDocx } from './fixtures/docx.js';
import { buildPdf, lineTexts } from './fixtures/pdf.js';

const parser = new ProcessParser({ timeoutMs: 30_000, memoryMb: 256 });

/** A one-page PDF whose page content is the given (already deflated) stream. */
function pdfWithContent(deflated: Buffer): Buffer {
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: Buffer | string) => {
    const buf = typeof part === 'string' ? Buffer.from(part, 'latin1') : part;
    parts.push(buf);
    length += buf.length;
  };
  const obj = (n: number, ...body: (Buffer | string)[]) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    body.forEach(push);
    push('\nendobj\n');
  };
  push('%PDF-1.7\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>');
  obj(4, `<< /Length ${deflated.length} /Filter /FlateDecode >>\nstream\n`, deflated, '\nendstream');
  const xref = length;
  push(`xref\n0 5\n0000000000 65535 f \n${[1, 2, 3, 4].map((n) => `${String(offsets[n]).padStart(10, '0')} 00000 n \n`).join('')}`);
  push(`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

/** A zip whose single deflated entry lies about its unpacked size. */
function lyingZip(name: string, data: Buffer, declaredSize: number): Buffer {
  const deflated = deflateRawSync(data);
  const nameBytes = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(deflated.length, 18);
  local.writeUInt32LE(declaredSize, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc32(data), 16);
  central.writeUInt32LE(deflated.length, 20);
  central.writeUInt32LE(declaredSize, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 42);
  const centralOffset = local.length + nameBytes.length + deflated.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + nameBytes.length, 12);
  end.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, nameBytes, deflated, central, nameBytes, end]);
}

/** Runs `work` and reports the longest time the event loop was blocked meanwhile. */
async function longestStall<T>(work: () => Promise<T>): Promise<{ result: PromiseSettledResult<T>; stallMs: number }> {
  let last = performance.now();
  let stallMs = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    stallMs = Math.max(stallMs, now - last - 10);
    last = now;
  }, 10);
  const [result] = await Promise.allSettled([work()]);
  clearInterval(timer);
  return { result, stallMs };
}

describe('the parsing sandbox', () => {
  it('reads PDFs page by page and Word files in a child process', async () => {
    const pdf = buildPdf([{ texts: lineTexts(['First page text.'], { top: 700 }) }, { texts: lineTexts(['Second.'], { top: 700 }) }]);
    expect(await parser.pdfPageCount(pdf)).toBe(2);
    const session = await parser.openPdf(pdf);
    try {
      expect(session.pageCount).toBe(2);
      expect((await session.readPage(1)).blocks).toMatchObject([{ type: 'paragraph', text: 'First page text.', page: 1 }]);
      const jpeg = await session.renderPage(2);
      expect(Buffer.isBuffer(jpeg)).toBe(true);
      expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    } finally {
      await session.close();
    }
    const blocks = await parser.parseDocx(buildDocx([{ heading: 'Leave' }, { paragraph: 'Staff get 25 days.' }]));
    expect(blocks.map((b) => b.type)).toContain('paragraph');
  });

  it('passes on the reason for files it cannot read', async () => {
    await expect(parser.pdfPageCount(buildPdf([{ texts: [] }], { encrypted: true }))).rejects.toThrow('password-protected');
    await expect(parser.pdfPageCount(Buffer.from('%PDF-1.7 broken'))).rejects.toBeInstanceOf(IngestError);
  });

  it('kills a child that takes too long, and keeps working afterwards', async () => {
    const impatient = new ProcessParser({ timeoutMs: 10, memoryMb: 256 });
    const pdf = buildPdf([{ texts: lineTexts(['Hello.'], { top: 700 }) }]);
    await expect(impatient.pdfPageCount(pdf)).rejects.toThrow('too much memory or time');
    expect(await parser.pdfPageCount(pdf)).toBe(1);
  });

  it('keeps a PDF decompression bomb away from the API thread', async () => {
    // About 120 MB of page content from a file of a few hundred KB. In-process, pdf.js
    // would decode and scan this on the API's own thread (finding #8: seconds of stall).
    const bomb = pdfWithContent(deflateSync(Buffer.alloc(120 * 1024 * 1024, 0x20)));
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const tight = new ProcessParser({ timeoutMs: 20_000, memoryMb: 256 });
    const { result, stallMs } = await longestStall(async () => {
      const session = await tight.openPdf(bomb);
      try {
        return await session.readPage(1);
      } finally {
        await session.close();
      }
    });
    // Whether the child finishes or is stopped, the API thread stays responsive.
    if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(IngestError);
    expect(stallMs).toBeLessThan(250);
  });

  it('measures Word files by really unpacking them, not by the sizes they declare', () => {
    // Declares 1 KB, unpacks to 120 MB: over the 100 MB budget.
    const bomb = lyingZip('word/document.xml', Buffer.alloc(120 * 1024 * 1024, 0x20), 1000);
    expect(() => assertSafeDocx(bomb)).toThrow('too large once unpacked');
    // An honest file passes.
    expect(() => assertSafeDocx(buildDocx([{ paragraph: 'Fine.' }]))).not.toThrow();
  });
});
