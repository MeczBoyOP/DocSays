import { createHash } from 'node:crypto';
import { EMBEDDING_DIMENSIONS, type Embedder } from '../../src/ai/embedder.js';

/**
 * A deterministic stand-in for the local model: hashed bag of words, normalised. Texts
 * that share words get similar vectors. Tests run with no model download.
 */
export class FakeEmbedder implements Embedder {
  readonly id = 'fake';
  readonly dimensions = EMBEDDING_DIMENSIONS;
  calls = 0;
  /** Runs before each batch; tests use it to pause or fail ingestion mid-way. */
  beforeBatch: ((texts: string[]) => Promise<void>) | null = null;

  async embedDocuments(texts: string[]): Promise<number[][]> {
    this.calls += 1;
    await this.beforeBatch?.(texts);
    return texts.map((text) => fakeVector(text));
  }

  async embedQuery(text: string): Promise<number[]> {
    return fakeVector(text);
  }
}

export function fakeVector(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const hash = createHash('sha1').update(word).digest();
    vector[hash.readUInt16LE(0) % EMBEDDING_DIMENSIONS]! += 1;
  }
  const norm = Math.hypot(...vector) || 1;
  return vector.map((v) => v / norm);
}
