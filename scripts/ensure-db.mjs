// Makes sure the development database is reachable before the app starts.
//
// - If PostgreSQL already answers on the host/port in DATABASE_URL (Docker, a local
//   service, a hosted database), nothing is done.
// - Otherwise, on Windows, it starts the private dev cluster (scripts/dev-db.ps1).
// - Otherwise it explains how to start one and exits with an error.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const envFile = join(root, '.env');

if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
} else if (!process.env.DATABASE_URL) {
  console.error('No .env file found. Copy .env.example to .env and fill in the values, then run this again.');
  process.exit(1);
}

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
    'Start one with pgvector (for example: docker compose up -d db) or point DATABASE_URL at a running server.',
);
process.exit(1);
