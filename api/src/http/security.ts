import { randomUUID } from 'node:crypto';
import cors from 'cors';
import type { RequestHandler } from 'express';
import helmet from 'helmet';
import { errors } from '../errors.js';
import type { Logger } from '../logger.js';

/** Gives every request an id (returned as X-Request-Id) and writes one access-log line. */
export function requestContext(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    const started = process.hrtime.bigint();
    // Captured now: inside a mounted router req.path is rewritten to the sub-path.
    // Path only: query strings and bodies may contain user content.
    const path = req.path;
    res.on('finish', () => {
      const ms = Number((process.hrtime.bigint() - started) / 1_000_000n);
      logger.info({ requestId, method: req.method, path, status: res.statusCode, ms }, 'request');
    });
    next();
  };
}

/** The API serves JSON only, so its content policy allows nothing at all. */
export function securityHeaders(): RequestHandler {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
  });
}

/** Only the configured web origins may read responses or send credentials. */
export function strictCors(allowedOrigins: string[]): RequestHandler {
  return cors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type'],
    maxAge: 600,
  });
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence in depth, on top of the SameSite=Lax cookie: a state-changing request
 * that a browser says is cross-site, or that names an origin we do not serve, is
 * refused before any handler runs. Non-browser clients send neither header.
 */
export function originGuard(allowedOrigins: string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = req.get('origin');
    if (origin !== undefined && !allowed.has(origin)) return next(errors.forbiddenOrigin());
    if (req.get('sec-fetch-site') === 'cross-site') return next(errors.forbiddenOrigin());
    next();
  };
}

/** Responses contain private data: never let a browser or proxy cache them. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
