import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/**
 * Loads the repo-root .env if there is one. Real environment variables always win.
 * Looks in this file's folder and up to three parents, which covers api/src (dev,
 * tests) and api/dist (bundle). In a container there is no .env: configuration
 * comes from the environment.
 */
export function loadDotEnv(): void {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth <= 3; depth += 1) {
    const candidate = join(dir, '.env');
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return;
    }
    dir = dirname(dir);
  }
}

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(0).max(65535).default(4000),
  DATABASE_URL: z.string({ error: 'DATABASE_URL is required' }).min(1),
  MIGRATION_DATABASE_URL: z.string().min(1).optional(),
  MIGRATE_ON_START: flag.default(true),
  WEB_ORIGIN: z.string().default('http://localhost:3100'),
  COOKIE_SECURE: flag.default(true),
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 90).default(24 * 7),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(20),
  AUTH_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(15 * 60),
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(30),
  CHAT_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(60),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  UPLOAD_MAX_MB: z.coerce.number().int().min(1).max(200).default(50),
  UPLOAD_MAX_PAGES: z.coerce.number().int().min(1).max(10_000).default(1000),
  UPLOAD_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(60),
  UPLOAD_CONCURRENT_PER_USER: z.coerce.number().int().min(1).max(20).default(2),
  UPLOAD_CONCURRENT_TOTAL: z.coerce.number().int().min(1).max(100).default(6),
  PARSE_ISOLATION: flag.default(true),
  PARSE_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(3600).default(120),
  PARSE_MEMORY_MB: z.coerce.number().int().min(128).max(16_384).default(1024),
  GROQ_API_KEY: z.string().min(1).optional(),
  GROQ_CHAT_MODEL: z.string().min(1).default('openai/gpt-oss-120b'),
  GROQ_FAST_MODEL: z.string().min(1).default('openai/gpt-oss-20b'),
  GROQ_VISION_MODEL: z.string().min(1).default('qwen/qwen3.8-27b'),
  GROQ_CHAT_FALLBACK_MODELS: z.string().default('qwen/qwen3.8-27b,openai/gpt-oss-20b'),
  RERANKER_MODEL: z.string().min(1).default('Xenova/ms-marco-MiniLM-L-6-v2'),
  ANSWER_MIN_SIMILARITY: z.coerce.number().min(-1).max(1).default(0.31),
  ANSWER_MIN_RELEVANCE: z.coerce.number().min(0).max(1).default(0.75),
  ANSWER_CONTEXT_MIN_SIMILARITY: z.coerce.number().min(-1).max(1).default(0.2),
  ANSWER_CONTEXT_MIN_RELEVANCE: z.coerce.number().min(0).max(1).default(0.02),
  ANSWER_CONTEXT_CHUNKS: z.coerce.number().int().min(1).max(12).default(5),
  VISION_ENABLED: flag.default(true),
  VISION_MAX_PAGES_PER_DOCUMENT: z.coerce.number().int().min(0).max(1000).default(10),
  VISION_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  VISION_GRACE_SECONDS: z.coerce.number().int().min(0).max(3600).default(20),
  INGEST_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  MODEL_CACHE_DIR: z.string().min(1).optional(),
  MODEL_DOWNLOAD: flag.default(true),
});

export interface RateLimitConfig {
  max: number;
  windowSeconds: number;
}

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  /** Owner connection, used only to run migrations at startup. */
  migrationDatabaseUrl: string | undefined;
  migrateOnStart: boolean;
  /** Exact browser origins allowed to call the API with credentials. */
  webOrigins: string[];
  cookieSecure: boolean;
  /** Number of reverse-proxy hops to trust for the client IP (0 = none). */
  trustProxy: number;
  sessionTtlSeconds: number;
  authRateLimit: RateLimitConfig;
  chatRateLimit: RateLimitConfig;
  logLevel: string;
  upload: {
    maxBytes: number;
    maxPages: number;
    rateLimit: RateLimitConfig;
    /** Uploads being received at once (each is held in memory until it is stored). */
    concurrentPerUser: number;
    concurrentTotal: number;
  };
  /** Untrusted files are parsed in a child process with a time and memory limit. */
  parsing: {
    isolate: boolean;
    timeoutMs: number;
    memoryMb: number;
  };
  ai: {
    /** Free-plan Groq key. Without it the app still works; model features are skipped. */
    groqApiKey: string | undefined;
    chatModel: string;
    /** Tried in order when the chat model is out of free quota. */
    chatFallbackModels: string[];
    fastModel: string;
    visionModel: string;
  };
  answer: {
    rerankerModel: string;
    /**
     * Gate 1 (CLAUDE.md invariant 3): unless some passage reaches minSimilarity (embedding
     * cosine) or minRelevance (reranker), the reply is "I couldn't find this in your
     * documents" and no answering model is called. Questions about a document as a whole
     * pass when it has passages. Calibrated by `pnpm run eval` (DECISIONS D46).
     */
    minSimilarity: number;
    minRelevance: number;
    /** Passages below both of these are never shown to the answering model. */
    contextMinSimilarity: number;
    contextMinRelevance: number;
    /** At most this many passages go to the answering model. */
    contextChunks: number;
  };
  vision: {
    enabled: boolean;
    maxPagesPerDocument: number;
    concurrency: number;
    /**
     * Table pages are read by the vision model while the text is embedded. Once embedding is
     * done, table pages not reached within this many seconds keep the PDF's own text, so the
     * free plan's per-minute limit cannot hold a document back for minutes. Scanned pages,
     * which have no other text, are always waited for.
     */
    graceSeconds: number;
  };
  ingestConcurrency: number;
  /** Where local models are cached; undefined means the repo's .cache/models. */
  modelCacheDir: string | undefined;
  modelDownload: boolean;
}

function parseOrigins(raw: string): string[] {
  const origins = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (origins.length === 0) throw new Error('WEB_ORIGIN must list at least one origin');
  for (const origin of origins) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`WEB_ORIGIN contains an invalid URL: ${origin}`);
    }
    if (parsed.origin !== origin) {
      throw new Error(`WEB_ORIGIN must be a bare origin such as ${parsed.origin}, got: ${origin}`);
    }
  }
  return origins;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty values ("KEY=") as unset so defaults apply.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ''));
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`);
    throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  const e = parsed.data;
  if (e.NODE_ENV === 'production' && !e.COOKIE_SECURE) {
    throw new Error('COOKIE_SECURE=false is not allowed in production');
  }
  return {
    nodeEnv: e.NODE_ENV,
    port: e.API_PORT,
    databaseUrl: e.DATABASE_URL,
    migrationDatabaseUrl: e.MIGRATION_DATABASE_URL,
    migrateOnStart: e.MIGRATE_ON_START,
    webOrigins: parseOrigins(e.WEB_ORIGIN),
    cookieSecure: e.COOKIE_SECURE,
    trustProxy: e.TRUST_PROXY,
    sessionTtlSeconds: e.SESSION_TTL_HOURS * 3600,
    authRateLimit: { max: e.AUTH_RATE_LIMIT_MAX, windowSeconds: e.AUTH_RATE_LIMIT_WINDOW_SECONDS },
    chatRateLimit: { max: e.CHAT_RATE_LIMIT_MAX, windowSeconds: e.CHAT_RATE_LIMIT_WINDOW_SECONDS },
    logLevel: e.LOG_LEVEL,
    upload: {
      maxBytes: e.UPLOAD_MAX_MB * 1024 * 1024,
      maxPages: e.UPLOAD_MAX_PAGES,
      rateLimit: { max: e.UPLOAD_RATE_LIMIT_MAX, windowSeconds: 3600 },
      concurrentPerUser: e.UPLOAD_CONCURRENT_PER_USER,
      concurrentTotal: e.UPLOAD_CONCURRENT_TOTAL,
    },
    parsing: {
      isolate: e.PARSE_ISOLATION,
      timeoutMs: e.PARSE_TIMEOUT_SECONDS * 1000,
      memoryMb: e.PARSE_MEMORY_MB,
    },
    ai: {
      groqApiKey: e.GROQ_API_KEY,
      chatModel: e.GROQ_CHAT_MODEL,
      chatFallbackModels: e.GROQ_CHAT_FALLBACK_MODELS.split(',')
        .map((model) => model.trim())
        .filter((model) => model.length > 0 && model !== e.GROQ_CHAT_MODEL),
      fastModel: e.GROQ_FAST_MODEL,
      visionModel: e.GROQ_VISION_MODEL,
    },
    answer: {
      rerankerModel: e.RERANKER_MODEL,
      minSimilarity: e.ANSWER_MIN_SIMILARITY,
      minRelevance: e.ANSWER_MIN_RELEVANCE,
      contextMinSimilarity: e.ANSWER_CONTEXT_MIN_SIMILARITY,
      contextMinRelevance: e.ANSWER_CONTEXT_MIN_RELEVANCE,
      contextChunks: e.ANSWER_CONTEXT_CHUNKS,
    },
    vision: {
      enabled: e.VISION_ENABLED && e.GROQ_API_KEY !== undefined,
      maxPagesPerDocument: e.VISION_MAX_PAGES_PER_DOCUMENT,
      concurrency: e.VISION_CONCURRENCY,
      graceSeconds: e.VISION_GRACE_SECONDS,
    },
    ingestConcurrency: e.INGEST_CONCURRENCY,
    modelCacheDir: e.MODEL_CACHE_DIR,
    modelDownload: e.MODEL_DOWNLOAD,
  };
}
