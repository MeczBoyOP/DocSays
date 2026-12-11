/**
 * Child-process side of the parsing sandbox (see sandbox.ts). It holds at most one open
 * PDF, answers one request at a time over IPC, and exits when the parent goes away.
 * It writes nothing to stdout or stderr (they are not even connected), so no document
 * text can reach a log from here.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { parseDocx } from './docx.js';
import { openPdf, readPdfPage, renderPdfPage } from './pdf.js';
import type { ChildReply, ChildRequest } from './sandbox.js';
import { IngestError } from './types.js';

let doc: PDFDocumentProxy | null = null;

const asBuffer = (bytes: Uint8Array): Buffer => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

async function handle(request: ChildRequest): Promise<unknown> {
  switch (request.op) {
    case 'pdfPageCount': {
      const opened = await openPdf(asBuffer(request.bytes));
      const count = opened.numPages;
      await opened.loadingTask.destroy();
      return count;
    }
    case 'openPdf':
      if (doc) await doc.loadingTask.destroy();
      doc = await openPdf(asBuffer(request.bytes));
      return doc.numPages;
    case 'readPage':
      if (!doc) throw new Error('No PDF is open.');
      return readPdfPage(doc, request.page);
    case 'renderPage':
      if (!doc) throw new Error('No PDF is open.');
      return renderPdfPage(doc, request.page);
    case 'parseDocx':
      return parseDocx(asBuffer(request.bytes));
  }
}

process.on('message', (request: ChildRequest) => {
  handle(request).then(
    (value) => send({ id: request.id, ok: true, value }),
    (err: unknown) =>
      send({
        id: request.id,
        ok: false,
        // Only our own user-facing messages cross over; anything else is reduced to its
        // type, because library error messages can quote file content.
        ingest: err instanceof IngestError,
        message: err instanceof IngestError ? err.message : err instanceof Error ? err.name : 'Error',
      }),
  );
});

function send(reply: ChildReply): void {
  process.send?.(reply);
}

process.on('disconnect', () => process.exit(0));
