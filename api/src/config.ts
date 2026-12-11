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
  };
}
