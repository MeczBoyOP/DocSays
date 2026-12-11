import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Turns text into vectors. Documents and questions are embedded differently. */
export interface Embedder {
  readonly id: string;
  readonly dimensions: number;
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

export const EMBEDDING_DIMENSIONS = 768;
const MODEL_ID = 'MongoDB/mdbr-leaf-ir';
/** The model card's retrieval prompt. Documents take no prefix. */
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';
const BATCH_SIZE = 16;

/** Repo-root `.cache/models` (git-ignored), unless MODEL_CACHE_DIR says otherwise. */
export function defaultModelCacheDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth <= 4; depth += 1) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return join(dir, '.cache', 'models');
    dir = dirname(dir);
  }
  return resolve('.cache', 'models');
}

type Transformers = typeof import('@huggingface/transformers');
type Loaded = {
  tokenizer: Awaited<ReturnType<Transformers['AutoTokenizer']['from_pretrained']>>;
  model: Awaited<ReturnType<Transformers['AutoModel']['from_pretrained']>>;
};

/**
 * Runs MongoDB/mdbr-leaf-ir in this process on the CPU (ONNX Runtime). No API key and no
 * network after the first download. The model loads on first use, not at startup.
 */
export class LocalEmbedder implements Embedder {
  readonly id = MODEL_ID;
  readonly dimensions = EMBEDDING_DIMENSIONS;
  #loading: Promise<Loaded> | undefined;
  /** One batch at a time: the CPU is shared with the web server. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly options: { cacheDir: string; allowDownload: boolean },
  ) {}

  #load(): Promise<Loaded> {
    this.#loading ??= (async () => {
      const t = await import('@huggingface/transformers');
      t.env.cacheDir = this.options.cacheDir;
      t.env.allowRemoteModels = this.options.allowDownload;
      t.env.allowLocalModels = false;
      const tokenizer = await t.AutoTokenizer.from_pretrained(MODEL_ID);
      const model = await t.AutoModel.from_pretrained(MODEL_ID, { dtype: 'fp32', device: 'cpu' });
      return { tokenizer, model };
    })().catch((error: unknown) => {
      this.#loading = undefined;
      throw error;
    });
    return this.#loading;
  }

  async #embed(texts: string[]): Promise<number[][]> {
    const { tokenizer, model } = await this.#load();
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE);
      const run = this.#queue.then(async () => {
        const inputs = tokenizer(batch, { padding: true, truncation: true, max_length: 512 });
        const result = (await model(inputs)) as Record<string, { tolist(): number[][]; dims: number[] } | undefined>;
        const tensor = result.sentence_embedding;
        if (!tensor) throw new Error(`${MODEL_ID} returned no sentence_embedding output`);
        return tensor.tolist().map(normalise);
      });
      this.#queue = run.catch(() => undefined);
      out.push(...(await run));
    }
    for (const vector of out) {
      if (vector.length !== this.dimensions) {
        throw new Error(`${MODEL_ID} returned ${vector.length} dimensions, expected ${this.dimensions}`);
      }
    }
    return out;
  }

  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.#embed(texts);
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vector] = await this.#embed([QUERY_PREFIX + text]);
    return vector!;
  }
}

function normalise(vector: number[]): number[] {
  let sum = 0;
  for (const v of vector) sum += v * v;
  const norm = Math.sqrt(sum) || 1;
  return vector.map((v) => v / norm);
}
