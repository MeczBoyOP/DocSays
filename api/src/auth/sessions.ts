import { createHash, randomBytes } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import type { Config } from '../config.js';
import { authDb, type UserId } from '../db/index.js';
import { errors } from '../errors.js';

/**
 * Server-side sessions.
 *
 * The cookie carries 32 random bytes (base64url). The database stores only the
 * SHA-256 of that value, so reading the sessions table does not yield usable cookies.
 * Logging out deletes the row: the cookie is dead from that moment, even if copied.
 */

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes in base64url, no padding

export function sessionCookieName(config: Pick<Config, 'cookieSecure'>): string {
  // The __Host- prefix makes browsers refuse the cookie unless it is Secure, has
  // Path=/ and no Domain, so a sibling subdomain cannot overwrite it.
  return config.cookieSecure ? '__Host-docsays_session' : 'docsays_session';
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

function cookieOptions(config: Pick<Config, 'cookieSecure'>) {
  return { httpOnly: true, secure: config.cookieSecure, sameSite: 'lax', path: '/' } as const;
}

/** Creates a session row and sets the cookie on the response. */
export async function startSession(res: Response, config: Config, userId: UserId): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = await authDb.createSession(userId, hashToken(token), config.sessionTtlSeconds);
  res.cookie(sessionCookieName(config), token, { ...cookieOptions(config), expires: expiresAt });
}

/** Deletes the session row named by the request's cookie, if there is one. */
export async function revokeRequestSession(req: Request, config: Config): Promise<void> {
  const token = readSessionToken(req, config);
  if (token) await authDb.deleteSession(hashToken(token));
}

/** Logout: revoke the session server-side, then tell the browser to drop the cookie. */
export async function endSession(req: Request, res: Response, config: Config): Promise<void> {
  await revokeRequestSession(req, config);
  clearSessionCookie(res, config);
}

export function clearSessionCookie(res: Response, config: Pick<Config, 'cookieSecure'>): void {
  res.clearCookie(sessionCookieName(config), cookieOptions(config));
}

/** Reads the session token from the Cookie header. Returns null unless well-formed. */
export function readSessionToken(req: Request, config: Pick<Config, 'cookieSecure'>): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const wanted = sessionCookieName(config);
  // Only SP and HTAB are cookie whitespace (RFC 6265). String.trim() would also strip
  // characters such as U+00A0 and accept a cookie whose name is not exactly ours.
  const strip = (s: string): string => s.replace(/^[ \t]+|[ \t]+$/g, '');
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (strip(part.slice(0, separator)) !== wanted) continue;
    const value = strip(part.slice(separator + 1));
    // Keep looking: a malformed cookie with our name must not hide a valid one.
    if (TOKEN_PATTERN.test(value)) return value;
  }
  return null;
}

export interface AuthContext {
  userId: UserId;
  email: string;
}

const AUTH_KEY = 'auth';

/** Rejects the request with 401 unless it carries a live session. */
export function requireUser(config: Config): RequestHandler {
  return async (req, res, next) => {
    const token = readSessionToken(req, config);
    if (!token) return next(errors.unauthorized());
    const session = await authDb.getSession(hashToken(token));
    if (!session) return next(errors.unauthorized());
    const context: AuthContext = { userId: session.userId, email: session.email };
    res.locals[AUTH_KEY] = context;
    next();
  };
}

/** The signed-in user for this request. Only valid behind requireUser(). */
export function currentUser(res: Response): AuthContext {
  const context = res.locals[AUTH_KEY] as AuthContext | undefined;
  if (!context) throw errors.unauthorized();
  return context;
}
