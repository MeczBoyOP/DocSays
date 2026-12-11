/**
 * Chat-model access. The only provider is Groq's free plan (OpenAI-compatible API).
 *
 * Free-plan limits are small (per model: 30 requests and 8K tokens a minute, 200K tokens a
 * day). When Groq says a limit is reached (429), a short wait is honoured; a long one turns
 * into LlmRateLimitedError so the caller can say "try again later". Nothing falls back to
 * a paid service. Prompts and answers are never logged.
 */
export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface CompletionRequest {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  /** Ask for a JSON object (the prompt must describe it). */
  json?: boolean;
  temperature?: number;
  signal?: AbortSignal;
}

export interface Llm {
  readonly available: boolean;
  complete(request: CompletionRequest): Promise<string>;
}

export class LlmUnavailableError extends Error {
  constructor(message = 'No language model is configured (GROQ_API_KEY is not set).') {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}

export class LlmRateLimitedError extends Error {
  constructor(readonly retryAfterSeconds: number | null) {
    super('The free model quota is used up for now. Try again later.');
    this.name = 'LlmRateLimitedError';
  }
}

export class LlmRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'LlmRequestError';
  }
}

/** Used when no key is set: everything that needs a model is skipped or reported. */
export const noLlm: Llm = {
  available: false,
  complete: () => Promise.reject(new LlmUnavailableError()),
};

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

/** Settings each model family needs on Groq. */
function modelParams(model: string): Record<string, unknown> {
  // gpt-oss always reasons; keep it short and out of the reply (reasoning_format is not
  // supported on these models, include_reasoning is).
  if (model.startsWith('openai/gpt-oss')) return { reasoning_effort: 'low', include_reasoning: false };
  // Qwen thinks only when asked; say "none" explicitly so thinking cannot eat the quota.
  if (model.startsWith('qwen/')) return { reasoning_effort: 'none' };
  return {};
}

export class GroqLlm implements Llm {
  readonly available = true;

  constructor(
    private readonly apiKey: string,
    private readonly options: { baseUrl?: string; maxWaitSeconds?: number; timeoutMs?: number } = {},
  ) {}

  async complete(request: CompletionRequest): Promise<string> {
    const url = `${this.options.baseUrl ?? 'https://api.groq.com/openai/v1'}/chat/completions`;
    const body = JSON.stringify({
      model: request.model,
      messages: request.messages,
      max_completion_tokens: request.maxTokens,
      temperature: request.temperature ?? 0.1,
      ...(request.json ? { response_format: { type: 'json_object' } } : {}),
      ...modelParams(request.model),
    });
    const maxWait = this.options.maxWaitSeconds ?? 65;

    for (let attempt = 0; ; attempt += 1) {
      const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 120_000);
      const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
          body,
          signal,
        });
      } catch (err) {
        if (request.signal?.aborted) throw err;
        if (attempt < 2) {
          await sleep(1000 * 2 ** attempt, request.signal);
          continue;
        }
        throw new LlmRequestError(0, 'Could not reach the language model service.');
      }

      if (response.ok) {
        const data = (await response.json()) as { choices?: { message?: { content?: string | null } }[] };
        const content = data.choices?.[0]?.message?.content;
        if (typeof content !== 'string') throw new LlmRequestError(502, 'The language model returned no text.');
        return content;
      }

      // Drain the body; its text is not logged (it can echo the prompt).
      await response.text().catch(() => '');
      if (response.status === 429) {
        const header = response.headers.get('retry-after');
        const retryAfter = header !== null && Number.isFinite(Number(header)) ? Number(header) : null;
        if (retryAfter !== null && retryAfter <= maxWait && attempt < 4) {
          await sleep((retryAfter + 0.5) * 1000, request.signal);
          continue;
        }
        throw new LlmRateLimitedError(retryAfter);
      }
      if (response.status >= 500 && attempt < 2) {
        await sleep(1500 * 2 ** attempt, request.signal);
        continue;
      }
      if (response.status === 413) {
        throw new LlmRequestError(413, 'The request was larger than the free model allows.');
      }
      throw new LlmRequestError(response.status, `The language model service answered ${response.status}.`);
    }
  }
}
