/**
 * Writes a scan-like PDF (a page image with no text layer) containing a table, to check
 * the vision path by hand. Usage: tsx scripts/make-scan-pdf.ts <output.pdf>
 */
import { writeFileSync } from 'node:fs';
import { openPdf, renderPdfPage } from '../src/ingest/pdf.js';
import { buildPdf, lineTexts, tableTexts } from '../test/fixtures/pdf.js';

const source = buildPdf([
  {
    texts: [
      { x: 72, y: 730, text: 'Warehouse stock report', size: 20 },
      ...lineTexts(['Stock levels counted on 30 November 2026.'], { top: 700 }),
      { x: 72, y: 660, text: 'Table 5: Stock by warehouse' },
      ...tableTexts(
        [
          ['Warehouse', 'Pallets', 'Value (EUR)'],
          ['Rotterdam', '1,240', '318,500'],
          ['Hamburg', '980', '251,300'],
          ['Antwerp', '1,515', '402,750'],
        ],
        { top: 635, columns: [72, 260, 400], lineHeight: 18 },
      ),
    ],
  },
]);
const doc = await openPdf(source);
const jpeg = await renderPdfPage(doc, 1, 1224);
await doc.loadingTask.destroy();
const out = process.argv[2] ?? 'scan.pdf';
writeFileSync(out, buildPdf([{ jpeg, width: 1224, height: 1584 }]));
console.log(`wrote ${out}`);
