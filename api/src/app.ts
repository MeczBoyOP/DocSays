import express, { type Express } from 'express';
import type { HealthResponse } from '@docsays/shared';
import type { AnswerModels } from './answer/answer.js';
import { createAuthRouter } from './auth/routes.js';
import { createChatsRouter } from './chats/routes.js';
import { createDocumentsRouter } from './documents/routes.js';
import type { Config } from './config.js';
import { pingDb } from './db/index.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { createParser, type Parser } from './ingest/parser.js';
import { noStore, originGuard, requestContext, securityHeaders, strictCors } from './http/security.js';
import type { Logger } from './logger.js';

export interface AppDependencies {
  config: Config;
  logger: Logger;
  /** Embedder, reranker and chat model used to answer questions. */
  models: AnswerModels;
  /** Called when an upload or retry queues work for the ingestion worker. */
  onQueued?: () => void;
  /** Defaults to the one the config describes (sandboxed unless PARSE_ISOLATION=false). */
  parser?: Parser;
}

/** Builds the Express app. The database must already be initialised. */
export function createApp({ config, logger, models, onQueued, parser }: AppDependencies): Express {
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
  app.use('/api/documents', createDocumentsRouter({ config, parser: parser ?? createParser(config.parsing), onQueued }));
  app.use(
    '/api/chats',
    createChatsRouter({
      config,
      answering: {
        models,
        logger,
        settings: {
          chatModels: [config.ai.chatModel, ...config.ai.chatFallbackModels],
          fastModel: config.ai.fastModel,
          minSimilarity: config.answer.minSimilarity,
          minRelevance: config.answer.minRelevance,
          contextMinSimilarity: config.answer.contextMinSimilarity,
          contextMinRelevance: config.answer.contextMinRelevance,
          contextChunks: config.answer.contextChunks,
        },
      },
    }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
