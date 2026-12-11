/**
 * Tries free models in order. Groq's free plan limits each model separately, so when one
 * is out of quota (429) or failing, the next may still answer. All are free; nothing here
 * ever falls back to a paid service.
 */
import { LlmRateLimitedError, LlmRequestError, type CompletionRequest, type Llm } from './llm.js';

export async function completeWithFallback(
  llm: Llm,
  models: string[],
  request: Omit<CompletionRequest, 'model'>,
): Promise<{ reply: string; model: string }> {
  let lastError: unknown = new LlmRateLimitedError(null);
  for (const model of models) {
    try {
      return { reply: await llm.complete({ ...request, model }), model };
    } catch (err) {
      if (request.signal?.aborted) throw err;
      const retryable =
        err instanceof LlmRateLimitedError ||
        (err instanceof LlmRequestError && (err.status === 0 || err.status === 413 || err.status >= 500));
      if (!retryable) throw err;
      lastError = err;
    }
  }
  throw lastError;
}
