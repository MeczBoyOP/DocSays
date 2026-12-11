import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import type { AnswerModels } from '../src/answer/answer.js';
import { createApp } from '../src/app.js';
import { fakeModels } from './fixtures/models.js';
import type { Config } from '../src/config.js';
import { closeDb, initDb } from '../src/db/index.js';
import { createLogger, type Logger } from '../src/logger.js';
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
    upload: {
      maxBytes: 5 * 1024 * 1024,
      maxPages: 50,
      rateLimit: { max: 10_000, windowSeconds: 3600 },
      concurrentPerUser: 50,
      concurrentTotal: 100,
    },
    // In-process by default for speed; sandbox.test.ts covers the child-process parser.
    parsing: { isolate: false, timeoutMs: 60_000, memoryMb: 512 },
    // Tests never call a real model: no key, no vision.
    ai: {
      groqApiKey: undefined,
      chatModel: 'test-chat',
      chatFallbackModels: [],
      fastModel: 'test-fast',
      visionModel: 'test-vision',
    },
    answer: {
      rerankerModel: 'test-reranker',
      minSimilarity: 0.25,
      minRelevance: 0.2,
      contextMinSimilarity: 0.2,
      contextMinRelevance: 0.02,
      contextChunks: 5,
    },
    vision: { enabled: false, maxPagesPerDocument: 0, concurrency: 1, graceSeconds: 20 },
    ingestConcurrency: 1,
    modelCacheDir: undefined,
    modelDownload: false,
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

export async function startApp(
  overrides: Partial<Config> = {},
  logger: Logger = createLogger('silent'),
  models: AnswerModels = fakeModels(),
): Promise<RunningApp> {
  openAppDb();
  const config = testConfig(overrides);
  const server = createApp({ config, logger, models }).listen(0, '127.0.0.1');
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
    options: { json?: unknown; raw?: string; form?: FormData; headers?: Record<string, string> } = {},
  ): Promise<TestResponse> {
    const headers: Record<string, string> = { ...options.headers };
    if (this.cookies.size > 0) {
      headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    let body: string | FormData | undefined;
    if (options.form !== undefined) {
      body = options.form;
    } else if (options.json !== undefined) {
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

  delete(path: string) {
    return this.request('DELETE', path);
  }

  private defaultChat: string | null = null;

  /**
   * This client's own chat, made on first use: documents live in a chat, so an upload
   * that names none goes here. Null when no chat can be made (signed out).
   */
  async chat(): Promise<string | null> {
    if (this.defaultChat) return this.defaultChat;
    const response = await this.post('/api/chats', {});
    if (response.status !== 201) return null;
    this.defaultChat = response.body.chat.id as string;
    return this.defaultChat;
  }

  /**
   * Multipart upload, as the browser sends it. A new document goes into `fields.chatId`,
   * else into this client's own chat (pass chatId: '' to send none at all).
   */
  async upload(file: { name: string; bytes: Buffer | string; type?: string }, fields: Record<string, string> = {}) {
    const all = { ...fields };
    if (all.mode !== 'new_version' && all.chatId === undefined) {
      const chatId = await this.chat();
      if (chatId) all.chatId = chatId;
    }
    if (all.chatId === '') delete all.chatId;
    const form = new FormData();
    for (const [key, value] of Object.entries(all)) form.append(key, value);
    const bytes = typeof file.bytes === 'string' ? Buffer.from(file.bytes, 'utf8') : file.bytes;
    form.append('file', new Blob([new Uint8Array(bytes)], { type: file.type ?? 'application/octet-stream' }), file.name);
    return this.request('POST', '/api/documents', { form });
  }

  /** Raw response bytes, for downloads. */
  async download(path: string): Promise<{ status: number; bytes: Buffer; headers: Headers }> {
    const headers: Record<string, string> = {};
    if (this.cookies.size > 0) headers.cookie = [...this.cookies].map(([n, v]) => `${n}=${v}`).join('; ');
    const response = await fetch(this.baseUrl + path, { headers });
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), headers: response.headers };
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
