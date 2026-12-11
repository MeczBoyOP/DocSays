import type { Request, RequestHandler, Response } from 'express';
import { currentUser } from '../auth/sessions.js';
import { AppError } from '../errors.js';

/**
 * Caps requests being handled at once, per signed-in user and in total. A rate limit counts
 * requests as they start; this counts the ones still running, which is what holds memory
 * (an upload body) or a slow resource (the CPU models, the free model quota).
 * Runs after requireUser.
 */
export function inFlightLimit(perUser: number, total: number, message: string): RequestHandler {
  const byUser = new Map<string, number>();
  let all = 0;
  return (_req: Request, res: Response, next: (err?: unknown) => void): void => {
    const user = currentUser(res).userId as string;
    const mine = byUser.get(user) ?? 0;
    if (mine >= perUser || all >= total) {
      next(new AppError(429, 'RATE_LIMITED', message));
      return;
    }
    byUser.set(user, mine + 1);
    all += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      all -= 1;
      const left = (byUser.get(user) ?? 1) - 1;
      if (left > 0) byUser.set(user, left);
      else byUser.delete(user);
    };
    res.on('close', release);
    res.on('finish', release);
    next();
  };
}
