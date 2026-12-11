import express, { type Express } from 'express';
import type { HealthResponse } from '@docsays/shared';
import { createAuthRouter } from './auth/routes.js';
import type { Config } from './config.js';
import { pingDb } from './db/index.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { noStore, originGuard, requestContext, securityHeaders, strictCors } from './http/security.js';
import type { Logger } from './logger.js';

export interface AppDependencies {
  config: Config;
  logger: Logger;
}

/** Builds the Express app. The database must already be initialised. */
export function createApp({ config, logger }: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  // How many proxy hops to trust for the client address used by rate limits.
  app.set('trust proxy', config.trustProxy);

  app.use(requestContext(logger));
  app.use(securityHeaders());
  app.use(strictCors(config.webOrigins));
  app.use(noStore);
  app.use(originGuard(config.webOrigins));
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', async (_req, res) => {
    await pingDb();
    const body: HealthResponse = { status: 'ok' };
    res.json(body);
  });

  app.use('/api/auth', createAuthRouter(config));

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
