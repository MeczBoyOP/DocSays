/**
 * What every parser (PDF, DOCX, Markdown, text) produces: the document as an ordered list
 * of blocks. Page numbers are 1-based and null for formats without pages.
 */
export type BlockSource = 'file' | 'vision';

export interface HeadingBlock {
  type: 'heading';
  level: number;
  text: string;
  page: number | null;
  source: BlockSource;
}

export interface ParagraphBlock {
  type: 'paragraph';
  text: string;
  page: number | null;
  source: BlockSource;
}

export interface TableBlock {
  type: 'table';
  caption: string | null;
  header: string[];
  rows: string[][];
  /** Page of each row, when a table runs over several pages. */
  rowPages?: (number | null)[];
  pageStart: number | null;
  pageEnd: number | null;
  source: BlockSource;
}

export type Block = HeadingBlock | ParagraphBlock | TableBlock;

export interface ParsedDocument {
  blocks: Block[];
  /** Number of pages, for formats that have them. */
  pageCount: number | null;
  /** Pages transcribed by the vision model. */
  visionPages: number;
  /** Pages with no readable text that could not be transcribed. */
  unreadablePages: number[];
}

/** A failure the user can act on. Its message is shown as the reason; it is not retried. */
export class IngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IngestError';
  }
}
