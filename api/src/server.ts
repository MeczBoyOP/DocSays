import { createApp } from './app.js';
import { loadConfig, loadDotEnv } from './config.js';
import { assertSafeDbRole, authDb, closeDb, initDb } from './db/index.js';
import { runMigrations } from './db/migrate.js';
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

  const app = createApp({ config, logger });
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

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    clearInterval(sweep);
    server.close(() => {
      closeDb()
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
