import { Router } from 'express';
import { loginInputSchema, signupInputSchema, type AuthResponse } from '@docsays/shared';
import type { Config } from '../config.js';
import { authDb } from '../db/index.js';
import { errors } from '../errors.js';
import { createRateLimiter, emailKey } from '../http/rate-limit.js';
import { parse } from '../http/validate.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { currentUser, endSession, requireUser, revokeRequestSession, startSession } from './sessions.js';

export function createAuthRouter(config: Config): Router {
  const router = Router();

  // Per client address: slows down sign-up spam and password guessing from one place.
  const perIp = createRateLimiter(config.authRateLimit);
  // Per target email: slows down guessing one account from many addresses.
  // Successful logins do not count, so the real owner is not penalised for logging in.
  const perEmail = createRateLimiter({
    ...config.authRateLimit,
    keyGenerator: emailKey,
    skipSuccessfulRequests: true,
  });

  router.post('/signup', perIp, async (req, res) => {
    const input = parse(signupInputSchema, req.body);
    const passwordHash = await hashPassword(input.password);
    const userId = await authDb.createUser(input.email, passwordHash);
    if (!userId) throw errors.emailTaken();
    await startSession(res, config, userId);
    const body: AuthResponse = { user: { id: userId, email: input.email } };
    res.status(201).json(body);
  });

  router.post('/login', perIp, perEmail, async (req, res) => {
    const input = parse(loginInputSchema, req.body);
    const user = await authDb.getUserByEmail(input.email);
    const ok = await verifyPassword(user ? user.passwordHash : null, input.password);
    // Same error whether the email is unknown or the password is wrong.
    if (!user || !ok) throw errors.invalidCredentials();
    // Drop any session this browser already had, then issue a fresh one.
    await revokeRequestSession(req, config);
    await startSession(res, config, user.id);
    const body: AuthResponse = { user: { id: user.id, email: user.email } };
    res.json(body);
  });

  // No session required: logging out twice, or with a dead cookie, still succeeds.
  router.post('/logout', async (req, res) => {
    await endSession(req, res, config);
    res.status(204).end();
  });

  router.get('/me', requireUser(config), (_req, res) => {
    const { userId, email } = currentUser(res);
    const body: AuthResponse = { user: { id: userId, email } };
    res.json(body);
  });

  return router;
}
