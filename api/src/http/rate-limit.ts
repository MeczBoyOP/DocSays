import { emailSchema } from '@docsays/shared';
import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { RateLimitConfig } from '../config.js';
import { errors } from '../errors.js';

export interface RateLimiterOptions extends RateLimitConfig {
  /** Defaults to the client address. */
  keyGenerator?: (req: Request) => string;
  skipSuccessfulRequests?: boolean;
}

/**
 * Fixed-window limiter kept in process memory. That is right for one API instance;
 * running several instances would need a shared store (see DECISIONS.md).
 * Rejections go through the normal error handler so they have the standard shape.
 */
export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  return rateLimit({
    windowMs: options.windowSeconds * 1000,
    limit: options.max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: options.skipSuccessfulRequests ?? false,
    ...(options.keyGenerator ? { keyGenerator: options.keyGenerator } : {}),
    handler: (_req, _res, next) => next(errors.rateLimited()),
  });
}

/**
 * Key by the email being tried, normalised by the same schema the login route uses, so
 * any spelling that logs in as an account counts against that account. Anything the
 * schema rejects cannot log in, and falls back to the client address.
 */
export function emailKey(req: Request): string {
  const parsed = emailSchema.safeParse((req.body as { email?: unknown } | undefined)?.email);
  if (parsed.success) return `email:${parsed.data}`;
  return `ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
}
