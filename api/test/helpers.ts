import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { closeDb, initDb } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';
import { testUrls } from './env.js';

export const WEB_ORIGIN = 'http://localhost:3100';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    nodeEnv: 'test',
    port: 0,
    databaseUrl: testUrls().appUrl,
    migrationDatabaseUrl: undefined,
    migrateOnStart: false,
    webOrigins: [WEB_ORIGIN],
    cookieSecure: true,
    trustProxy: 0,
    sessionTtlSeconds: 3600,
    // Generous by default so ordinary tests never trip a limit; the rate-limit
    // tests build their own app with small numbers.
    authRateLimit: { max: 10_000, windowSeconds: 60 },
    chatRateLimit: { max: 10_000, windowSeconds: 60 },
    logLevel: 'silent',
    ...overrides,
  };
}

let dbReady = false;

/** Opens the API's own (unprivileged) connection pool once per test file. */
export function openAppDb(): void {
  if (dbReady) return;
  initDb(testUrls().appUrl);
  dbReady = true;
}

export async function closeAppDb(): Promise<void> {
  if (!dbReady) return;
  await closeDb();
  dbReady = false;
}

export interface RunningApp {
  baseUrl: string;
  config: Config;
  close(): Promise<void>;
}

export async function startApp(overrides: Partial<Config> = {}): Promise<RunningApp> {
  openAppDb();
  const config = testConfig(overrides);
  const server = createApp({ config, logger: createLogger('silent') }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    config,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export interface TestResponse<Body = any> {
  status: number;
  body: Body;
  headers: Headers;
  setCookies: string[];
}

/** A tiny HTTP client that keeps cookies like a browser tab would. */
export class TestClient {
  readonly cookies = new Map<string, string>();

  constructor(private readonly baseUrl: string) {}

  async request(
    method: string,
    path: string,
    options: { json?: unknown; raw?: string; headers?: Record<string, string> } = {},
  ): Promise<TestResponse> {
    const headers: Record<string, string> = { ...options.headers };
    if (this.cookies.size > 0) {
      headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    let body: string | undefined;
    if (options.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.json);
    } else if (options.raw !== undefined) {
      headers['content-type'] ??= 'application/json';
      body = options.raw;
    }
    const response = await fetch(this.baseUrl + path, { method, headers, body, redirect: 'manual' });
    const setCookies = response.headers.getSetCookie();
    for (const line of setCookies) this.store(line);
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = text;
    }
    return { status: response.status, body: parsed, headers: response.headers, setCookies };
  }

  get(path: string, headers?: Record<string, string>) {
    return this.request('GET', path, { headers });
  }

  post(path: string, json?: unknown, headers?: Record<string, string>) {
    return this.request('POST', path, { json, headers });
  }

  private store(setCookie: string): void {
    const [pair = '', ...attributes] = setCookie.split(';').map((part) => part.trim());
    const separator = pair.indexOf('=');
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    const expires = attributes.find((attribute) => attribute.toLowerCase().startsWith('expires='));
    const expired = expires !== undefined && new Date(expires.slice('expires='.length)).getTime() <= Date.now();
    if (value === '' || expired) this.cookies.delete(name);
    else this.cookies.set(name, value);
  }
}

export function uniqueEmail(): string {
  return `user-${randomUUID()}@example.com`;
}

export const VALID_PASSWORD = 'correct-horse-battery';

export async function signUp(client: TestClient, email = uniqueEmail(), password = VALID_PASSWORD) {
  const response = await client.post('/api/auth/signup', { email, password });
  if (response.status !== 201) throw new Error(`sign-up failed: ${response.status} ${JSON.stringify(response.body)}`);
  return { email, password, userId: response.body.user.id as string };
}

/** Owner connection: sees everything. Used by tests to inspect or arrange data. */
export async function ownerClient(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: testUrls().ownerUrl });
  await client.connect();
  return client;
}

/** A raw connection as the API's role, with no helper in the way. */
export async function rawAppClient(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: testUrls().appUrl });
  await client.connect();
  return client;
}
