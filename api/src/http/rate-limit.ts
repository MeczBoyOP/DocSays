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

/** Key by the email being tried; fall back to the client address if none was sent. */
export function emailKey(req: Request): string {
  const email: unknown = (req.body as { email?: unknown } | undefined)?.email;
  if (typeof email === 'string' && email.length > 0 && email.length <= 254) {
    return `email:${email.trim().toLowerCase()}`;
  }
  return `ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
}
