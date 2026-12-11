// Makes sure the development database is reachable before the app starts.
//
// - With no .env yet, it copies .env.example (local-only passwords), so a fresh clone runs
//   with `pnpm install` and `pnpm run dev` alone.
// - If PostgreSQL already answers on the host/port in DATABASE_URL (Docker, a local
//   service, a hosted database), nothing is done.
// - Otherwise, if Docker is running, it starts the database in docker-compose.yml
//   (PostgreSQL 16 + pgvector) and waits until it accepts connections.
// - Otherwise, on Windows, it starts the private dev cluster (scripts/dev-db.ps1).
// - Otherwise it explains how to start one and exits with an error.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const envFile = join(root, '.env');

if (!existsSync(envFile) && !process.env.DATABASE_URL) {
  copyFileSync(join(root, '.env.example'), envFile);
  console.log('No .env found: created one from .env.example. Add a free GROQ_API_KEY to it for generated answers.');
}
if (existsSync(envFile)) process.loadEnvFile(envFile);

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is not set (see .env.example).');
  process.exit(1);
}

const { hostname, port } = new URL(databaseUrl);
const target = { host: hostname, port: Number(port || 5432) };

function reachable({ host, port }) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(2000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

if (await reachable(target)) process.exit(0);

const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(hostname);

/** True when the Docker daemon answers (not merely when the CLI is installed). */
function dockerRunning() {
  const result = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { stdio: 'ignore' });
  return result.status === 0;
}

if (isLocal && dockerRunning()) {
  // The owner login the migrations use is the one the container is created with.
  const owner = new URL(process.env.MIGRATION_DATABASE_URL ?? databaseUrl);
  console.log(`PostgreSQL is not running on ${target.host}:${target.port}. Starting it in Docker (docker-compose.yml)...`);
  const result = spawnSync('docker', ['compose', '-f', join(root, 'docker-compose.yml'), 'up', '-d', '--wait', 'db'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      DOCSAYS_DB_PORT: String(target.port),
      DOCSAYS_DB_USER: decodeURIComponent(owner.username || 'postgres'),
      DOCSAYS_DB_PASSWORD: decodeURIComponent(owner.password),
      DOCSAYS_DB_NAME: decodeURIComponent(owner.pathname.slice(1) || 'docsays'),
    },
  });
  if (result.status === 0 && (await reachable(target))) process.exit(0);
  console.error('Could not start the database in Docker. See the message above.');
  process.exit(1);
}

if (process.platform === 'win32' && isLocal) {
  console.log(`PostgreSQL is not running on ${target.host}:${target.port}. Starting the private dev cluster...`);
  const result = spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'dev-db.ps1'), 'start'],
    { stdio: 'inherit' },
  );
  if (result.status === 0 && (await reachable(target))) process.exit(0);
  console.error('Could not start the dev database. See the message above.');
  process.exit(1);
}

console.error(
  `PostgreSQL is not reachable at ${target.host}:${target.port}.\n` +
    'Start Docker and run this again, or point DATABASE_URL and MIGRATION_DATABASE_URL at a PostgreSQL 16+ with pgvector.',
);
process.exit(1);
