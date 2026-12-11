import { defaultModelCacheDir, LocalEmbedder } from './ai/embedder.js';
import { GroqLlm, noLlm } from './ai/llm.js';
import { LocalReranker } from './ai/reranker.js';
import { createApp } from './app.js';
import { loadConfig, loadDotEnv } from './config.js';
import { assertSafeDbRole, authDb, closeDb, initDb } from './db/index.js';
import { runMigrations } from './db/migrate.js';
import { createParser } from './ingest/parser.js';
import { IngestWorker } from './ingest/worker.js';
import { createLogger } from './logger.js';

loadDotEnv();
const config = loadConfig();
const logger = createLogger(config.logLevel);

async function main(): Promise<void> {
  // Migrations run with the owner connection, before the API opens its own
  // (unprivileged) pool. The owner URL is then removed from this process.
  if (config.migrateOnStart && config.migrationDatabaseUrl) {
    const applied = await runMigrations({
      ownerUrl: config.migrationDatabaseUrl,
      appUrl: config.databaseUrl,
      log: (message) => logger.info(message),
    });
    logger.info({ applied: applied.length }, 'migrations checked');
  }
  delete process.env.MIGRATION_DATABASE_URL;

  initDb(config.databaseUrl, (err) => logger.error({ err: err.message }, 'idle database client error'));
  await assertSafeDbRole();

  const embedder = new LocalEmbedder({
    cacheDir: config.modelCacheDir ?? defaultModelCacheDir(),
    allowDownload: config.modelDownload,
  });
  const llm = config.ai.groqApiKey ? new GroqLlm(config.ai.groqApiKey) : noLlm;
  const parser = createParser(config.parsing);
  const worker = new IngestWorker(
    {
      embedder,
      llm,
      parser,
      logger,
      settings: {
        fastModel: config.ai.fastModel,
        visionModel: config.ai.visionModel,
        visionEnabled: config.vision.enabled,
        visionMaxPages: config.vision.maxPagesPerDocument,
        visionGraceMs: config.vision.graceSeconds * 1000,
        maxPages: config.upload.maxPages,
      },
    },
    { concurrency: config.ingestConcurrency, logger },
  );
  logger.info(
    {
      llm: llm.available ? 'groq' : 'none',
      vision: config.vision.enabled,
      embedder: embedder.id,
      reranker: config.answer.rerankerModel,
      chatModels: 1 + config.ai.chatFallbackModels.length,
      parsing: config.parsing.isolate ? 'sandboxed' : 'in-process',
    },
    'models configured',
  );

  const reranker = new LocalReranker({
    cacheDir: config.modelCacheDir ?? defaultModelCacheDir(),
    allowDownload: config.modelDownload,
    model: config.answer.rerankerModel,
  });
  const app = createApp({ config, logger, parser, models: { embedder, reranker, llm }, onQueued: () => worker.wake() });
  // Express 5 calls this callback with the error when binding fails (e.g. port in use).
  const server = app.listen(config.port, (err?: Error) => {
    if (err) {
      logger.fatal({ port: config.port, err: err.message }, 'could not listen');
      process.exit(1);
    }
    logger.info({ port: config.port, env: config.nodeEnv }, 'api listening');
  });

  const sweep = setInterval(
    () => {
      authDb
        .deleteExpiredSessions()
        .then((removed) => removed > 0 && logger.info({ removed }, 'expired sessions removed'))
        .catch((err: unknown) => logger.error({ err: String(err) }, 'session sweep failed'));
    },
    60 * 60 * 1000,
  );
  sweep.unref();
  worker.start();

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    clearInterval(sweep);
    server.close(() => {
      worker
        .stop()
        .then(() => closeDb())
        .catch(() => undefined)
        .finally(() => process.exit(0));
    });
    // Do not hang forever on a stuck connection.
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  logger.fatal({ err: err instanceof Error ? err.message : String(err) }, 'failed to start');
  process.exit(1);
});
