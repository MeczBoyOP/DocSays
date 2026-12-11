/**
 * Scores how well each passage answers a question, reading both together (a cross-encoder),
 * which is far more precise than comparing vectors. Runs locally, int8 ONNX. The default is
 * Xenova/ms-marco-MiniLM-L-6-v2 (23 MB, Apache-2.0): on the development machine it scores
 * 20 passages in about 2 s, where gte-reranker-modernbert-base took 14 s (DECISIONS D28).
 * RERANKER_MODEL picks another cross-encoder.
 *
 * The score is the model's relevance logit passed through a sigmoid, so it lies in 0..1
 * and is comparable across questions. Gate 1 (CLAUDE.md invariant 3) compares the best
 * score with a threshold calibrated on the eval set.
 */
import { onCpu } from './cpu.js';

export interface Reranker {
  readonly id: string;
  /** One score per passage, in the same order, each in 0..1. */
  score(question: string, passages: string[]): Promise<number[]>;
}

export const DEFAULT_RERANKER_MODEL = 'Xenova/ms-marco-MiniLM-L-6-v2';
const BATCH_SIZE = 8;
const MAX_TOKENS = 512;

type Transformers = typeof import('@huggingface/transformers');
type Loaded = {
  tokenizer: Awaited<ReturnType<Transformers['AutoTokenizer']['from_pretrained']>>;
  model: Awaited<ReturnType<Transformers['AutoModelForSequenceClassification']['from_pretrained']>>;
};

export class LocalReranker implements Reranker {
  readonly id: string;
  #loading: Promise<Loaded> | undefined;

  constructor(private readonly options: { cacheDir: string; allowDownload: boolean; model?: string }) {
    this.id = options.model ?? DEFAULT_RERANKER_MODEL;
  }

  #load(): Promise<Loaded> {
    this.#loading ??= (async () => {
      const t = await import('@huggingface/transformers');
      t.env.cacheDir = this.options.cacheDir;
      t.env.allowRemoteModels = this.options.allowDownload;
      t.env.allowLocalModels = false;
      const tokenizer = await t.AutoTokenizer.from_pretrained(this.id);
      const model = await t.AutoModelForSequenceClassification.from_pretrained(this.id, { dtype: 'q8', device: 'cpu' });
      return { tokenizer, model };
    })().catch((error: unknown) => {
      this.#loading = undefined;
      throw error;
    });
    return this.#loading;
  }

  async score(question: string, passages: string[]): Promise<number[]> {
    if (passages.length === 0) return [];
    const { tokenizer, model } = await this.#load();
    const scores: number[] = [];
    for (let i = 0; i < passages.length; i += BATCH_SIZE) {
      const batch = passages.slice(i, i + BATCH_SIZE);
      const logits = await onCpu(async () => {
        const inputs = tokenizer(new Array<string>(batch.length).fill(question), {
          text_pair: batch,
          padding: true,
          truncation: true,
          max_length: MAX_TOKENS,
        });
        const output = (await model(inputs)) as { logits?: { tolist(): number[][] } };
        if (!output.logits) throw new Error(`${this.id} returned no logits`);
        return output.logits.tolist();
      });
      for (const row of logits) scores.push(sigmoid(row[0] ?? Number.NEGATIVE_INFINITY));
    }
    return scores;
  }
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}
