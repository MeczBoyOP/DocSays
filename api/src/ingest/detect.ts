/**
 * Decides what a file really is from its bytes (never from its name or the browser's
 * Content-Type), and rejects files we cannot read with a reason the user can act on.
 */
import { inflateRawSync } from 'node:zlib';
import type { FileType } from '@docsays/shared';
import { IngestError } from './types.js';

export type Detection = { ok: true; type: FileType } | { ok: false; unsupported: true } | { ok: false; message: string };

const PDF_MAGIC = Buffer.from('%PDF-', 'latin1');
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/**
 * Unzipped size and entry limits for DOCX, against zip bombs. The size counts the parts
 * the reader actually unpacks (everything but word/media, whose images are never read),
 * measured by really inflating them with a hard output cap: the sizes a zip declares are
 * written by whoever made the file and prove nothing.
 */
export const DOCX_MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
export const DOCX_MAX_ENTRIES = 5000;

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? '' : fileName.slice(dot + 1).toLowerCase();
}

export function detectFileType(bytes: Buffer, fileName: string): Detection {
  const ext = extensionOf(fileName);
  // The PDF header may follow a little junk; readers accept it within the first 1 KB.
  if (bytes.subarray(0, 1024).includes(PDF_MAGIC)) return { ok: true, type: 'pdf' };
  if (bytes.subarray(0, 4).equals(ZIP_MAGIC)) {
    const entries = readZipEntries(bytes);
    if (!entries) return { ok: false, message: 'This Word file is damaged and cannot be opened.' };
    if (!entries.some((entry) => entry.name === 'word/document.xml')) return { ok: false, unsupported: true };
    return { ok: true, type: 'docx' };
  }
  if (bytes.subarray(0, 8).equals(OLE_MAGIC)) {
    if (ext === 'doc' || ext === 'docx') {
      return {
        ok: false,
        message:
          'This Word file is password-protected or in the old .doc format. Save it as .docx without a password and upload it again.',
      };
    }
    return { ok: false, unsupported: true };
  }
  if (ext === 'txt' || ext === 'md' || ext === 'markdown') {
    if (decodeText(bytes) === null) {
      return { ok: false, message: 'This text file is not valid UTF-8 text. Save it as UTF-8 and upload it again.' };
    }
    return { ok: true, type: ext === 'txt' ? 'txt' : 'md' };
  }
  return { ok: false, unsupported: true };
}

/** UTF-8 text without a BOM, or null if the bytes are not UTF-8 text. */
export function decodeText(bytes: Buffer): string | null {
  // UTF-16 files start with a BOM and are full of NUL bytes; neither is UTF-8 text.
  if (bytes.includes(0)) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return null;
  }
}

export interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate. */
  method: number;
  compressedSize: number;
  /** As declared by the file: not to be trusted. */
  uncompressedSize: number;
  localHeaderOffset: number;
}

/** Reads the zip central directory without unpacking anything. Null if it is not a valid zip. */
export function readZipEntries(bytes: Buffer): ZipEntry[] | null {
  const EOCD = 0x06054b50;
  const searchFrom = Math.max(0, bytes.length - 65_557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= searchFrom; i -= 1) {
    if (bytes.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return null;
  const count = bytes.readUInt16LE(eocd + 10);
  const offset = bytes.readUInt32LE(eocd + 16);
  // ZIP64 markers: no real DOCX within our size limit needs them.
  if (count === 0xffff || offset === 0xffffffff) return null;
  const entries: ZipEntry[] = [];
  let pos = offset;
  for (let n = 0; n < count; n += 1) {
    if (pos + 46 > bytes.length || bytes.readUInt32LE(pos) !== 0x02014b50) return null;
    const method = bytes.readUInt16LE(pos + 10);
    const compressedSize = bytes.readUInt32LE(pos + 20);
    const uncompressedSize = bytes.readUInt32LE(pos + 24);
    const nameLength = bytes.readUInt16LE(pos + 28);
    const extraLength = bytes.readUInt16LE(pos + 30);
    const commentLength = bytes.readUInt16LE(pos + 32);
    const localHeaderOffset = bytes.readUInt32LE(pos + 42);
    if (pos + 46 + nameLength > bytes.length) return null;
    const name = bytes.toString('utf8', pos + 46, pos + 46 + nameLength);
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Throws IngestError if a DOCX would unpack to something unreasonable. */
export function assertSafeDocx(bytes: Buffer): void {
  const entries = readZipEntries(bytes);
  if (!entries) throw new IngestError('This Word file is damaged and cannot be opened.');
  if (entries.length > DOCX_MAX_ENTRIES) throw new IngestError('This Word file has too many parts to process.');
  const damaged = () => new IngestError('This Word file is damaged and cannot be opened.');
  const tooLarge = () => new IngestError('This Word file is too large once unpacked to process.');
  let budget = DOCX_MAX_UNCOMPRESSED_BYTES;
  for (const entry of entries) {
    if (entry.name.endsWith('/') || /^word\/media\//i.test(entry.name)) continue;
    const at = entry.localHeaderOffset;
    if (at + 30 > bytes.length || bytes.readUInt32LE(at) !== 0x04034b50) throw damaged();
    const start = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
    const end = start + entry.compressedSize;
    if (end > bytes.length) throw damaged();
    let realSize: number;
    if (entry.method === 0) {
      realSize = entry.compressedSize;
    } else if (entry.method === 8) {
      try {
        // Inflates for real, but never past what is left of the budget.
        realSize = inflateRawSync(bytes.subarray(start, end), { maxOutputLength: Math.max(1, budget) }).length;
      } catch (err) {
        if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge();
        throw damaged();
      }
    } else {
      throw damaged();
    }
    budget -= realSize;
    if (budget < 0) throw tooLarge();
  }
}
