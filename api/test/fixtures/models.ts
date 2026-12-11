import type { AnswerModels } from '../../src/answer/answer.js';
import type { CompletionRequest, Llm } from '../../src/ai/llm.js';
import { LlmUnavailableError } from '../../src/ai/llm.js';
import type { Reranker } from '../../src/ai/reranker.js';
import { FakeEmbedder } from './embedder.js';

const STOP = new Set([
  'the', 'and', 'for', 'are', 'was', 'what', 'which', 'who', 'how', 'when', 'where', 'why', 'does', 'did',
  'this', 'that', 'with', 'from', 'about', 'into', 'its', 'our', 'your', 'their', 'there', 'have', 'has',
]);

function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 3 && !STOP.has(w));
}

/**
 * Stand-in for the cross-encoder: the share of the question's content words found in the
 * passage. A passage about something else scores 0, so Gate 1 can be tested exactly.
 */
export class FakeReranker implements Reranker {
  readonly id = 'fake-reranker';
  calls = 0;

  async score(question: string, passages: string[]): Promise<number[]> {
    this.calls += 1;
    const wanted = [...new Set(words(question))];
    return passages.map((passage) => {
      if (wanted.length === 0) return 0;
      const have = new Set(words(passage));
      return wanted.filter((w) => have.has(w)).length / wanted.length;
    });
  }
}

/** A chat model whose replies the test writes. Records every request it gets. */
export class ScriptedLlm implements Llm {
  available = true;
  readonly calls: CompletionRequest[] = [];
  reply: (request: CompletionRequest) => string | Promise<string> = () => {
    throw new Error('ScriptedLlm: no reply scripted');
  };

  async complete(request: CompletionRequest): Promise<string> {
    if (!this.available) throw new LlmUnavailableError();
    this.calls.push(request);
    return this.reply(request);
  }
}

export function fakeModels(): AnswerModels & { embedder: FakeEmbedder; reranker: FakeReranker; llm: ScriptedLlm } {
  return { embedder: new FakeEmbedder(), reranker: new FakeReranker(), llm: new ScriptedLlm() };
}
