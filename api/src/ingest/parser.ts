/**
 * The one door through which untrusted file bytes are parsed.
 *
 * Uploaded files are written by other people (brief point 5). A crafted PDF or Word file
 * can inflate a few kilobytes into gigabytes, or spin for minutes, and pdf.js runs on the
 * calling thread in Node. So by default every parse happens in a short-lived child
 * process with a heap limit and a per-step time limit (see sandbox.ts): a hostile file
 * can only kill its own child, never the API that serves everyone else. The in-process
 * parser exists for unit tests and for machines where spawning is not possible.
 */
import { parseDocx } from './docx.js';
import { openPdf, readPdfPage, renderPdfPage, type PdfPageResult } from './pdf.js';
import { ProcessParser } from './sandbox.js';
import type { Block } from './types.js';

export interface PdfSession {
  readonly pageCount: number;
  readPage(pageNumber: number): Promise<PdfPageResult>;
  /** A JPEG of the page, for the vision model. */
  renderPage(pageNumber: number): Promise<Buffer>;
  close(): Promise<void>;
}

export interface Parser {
  /** Opens the PDF just far enough to count its pages; throws IngestError if it cannot. */
  pdfPageCount(bytes: Buffer): Promise<number>;
  openPdf(bytes: Buffer): Promise<PdfSession>;
  parseDocx(bytes: Buffer): Promise<Block[]>;
}

export const inProcessParser: Parser = {
  async pdfPageCount(bytes) {
    const doc = await openPdf(bytes);
    try {
      return doc.numPages;
    } finally {
      await doc.loadingTask.destroy();
    }
  },
  async openPdf(bytes) {
    const doc = await openPdf(bytes);
    return {
      pageCount: doc.numPages,
      readPage: (n) => readPdfPage(doc, n),
      renderPage: (n) => renderPdfPage(doc, n),
      close: () => doc.loadingTask.destroy(),
    };
  },
  parseDocx: (bytes) => parseDocx(bytes),
};

export function createParser(options: { isolate: boolean; timeoutMs: number; memoryMb: number }): Parser {
  return options.isolate ? new ProcessParser(options) : inProcessParser;
}
