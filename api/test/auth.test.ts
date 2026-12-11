import { createHash } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeAppDb,
  ownerClient,
  signUp,
  startApp,
  TestClient,
  uniqueEmail,
  VALID_PASSWORD,
  WEB_ORIGIN,
  type RunningApp,
} from './helpers.js';

const COOKIE = '__Host-docsays_session';

let app: RunningApp;
let owner: pg.Client;

beforeAll(async () => {
  app = await startApp();
  owner = await ownerClient();
});

afterAll(async () => {
  await app.close();
  await owner.end();
  await closeAppDb();
});

function expectErrorShape(body: any, code: string): void {
  expect(body).toEqual({
    error: expect.objectContaining({ code, message: expect.any(String), requestId: expect.any(String) }),
  });
}

describe('sign-up', () => {
  it('creates the account, signs the user in and returns the user', async () => {
    const client = new TestClient(app.baseUrl);
    const email = uniqueEmail();
    const response = await client.post('/api/auth/signup', { email, password: VALID_PASSWORD });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({ user: { id: expect.any(String), email } });
    expect(client.cookies.has(COOKIE)).toBe(true);

    const me = await client.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
  });

  it('sets an httpOnly, Secure, SameSite=Lax, host-only cookie', async () => {
    const client = new TestClient(app.baseUrl);
    const response = await client.post('/api/auth/signup', { email: uniqueEmail(), password: VALID_PASSWORD });

    expect(response.setCookies).toHaveLength(1);
    const attributes = response.setCookies[0]!.split(';').map((part) => part.trim().toLowerCase());
    expect(attributes[0]).toMatch(/^__host-docsays_session=[a-z0-9_-]{43}$/);
    expect(attributes).toContain('httponly');
    expect(attributes).toContain('secure');
    expect(attributes).toContain('samesite=lax');
    expect(attributes).toContain('path=/');
    expect(attributes.some((attribute) => attribute.startsWith('domain='))).toBe(false);
    expect(attributes.some((attribute) => attribute.startsWith('expires='))).toBe(true);
  });

  it('stores an Argon2id hash, never the password', async () => {
    const client = new TestClient(app.baseUrl);
    const { email } = await signUp(client);
    const { rows } = await owner.query('SELECT password_hash FROM users WHERE email = $1', [email]);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(rows[0].password_hash).not.toContain(VALID_PASSWORD);
  });

  it('stores only a hash of the session token', async () => {
    const client = new TestClient(app.baseUrl);
    const { userId } = await signUp(client);
    const token = client.cookies.get(COOKIE)!;
    const { rows } = await owner.query('SELECT token_hash FROM sessions WHERE user_id = $1', [userId]);
    expect(rows).toHaveLength(1);
    const stored: Buffer = rows[0].token_hash;
    expect(stored.equals(createHash('sha256').update(token).digest())).toBe(true);
    expect(stored.toString('base64url')).not.toBe(token);
  });

  it('normalises the email and refuses a second account for it', async () => {
    const client = new TestClient(app.baseUrl);
    const email = uniqueEmail();
    await signUp(client, email);

    const again = await new TestClient(app.baseUrl).post('/api/auth/signup', {
      email: `  ${email.toUpperCase()} `,
      password: VALID_PASSWORD,
    });
    expect(again.status).toBe(409);
    expectErrorShape(again.body, 'EMAIL_TAKEN');
    expect(again.setCookies).toHaveLength(0);
  });

  it.each([
    ['a missing body', undefined],
    ['a bad email', { email: 'not-an-email', password: VALID_PASSWORD }],
    ['a short password', { email: 'a@example.com', password: 'short' }],
    ['an over-long password', { email: 'a@example.com', password: 'x'.repeat(129) }],
    ['a non-string password', { email: 'a@example.com', password: 12345678901 }],
    ['an unknown field', { email: 'a@example.com', password: VALID_PASSWORD, role: 'admin' }],
  ])('rejects %s with field details and creates nothing', async (_label, payload) => {
    const before = await owner.query('SELECT count(*)::int AS n FROM users');
    const response = await new TestClient(app.baseUrl).post('/api/auth/signup', payload);
    expect(response.status).toBe(400);
    expectErrorShape(response.body, 'VALIDATION_ERROR');
    expect(response.body.error.details.length).toBeGreaterThan(0);
    for (const issue of response.body.error.details) {
      expect(issue).toEqual({ path: expect.any(String), message: expect.any(String) });
    }
    expect(JSON.stringify(response.body)).not.toContain(VALID_PASSWORD);
    const after = await owner.query('SELECT count(*)::int AS n FROM users');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});

describe('login', () => {
  it('signs in with the right password', async () => {
    const { email, password } = await signUp(new TestClient(app.baseUrl));
    const client = new TestClient(app.baseUrl);
    const response = await client.post('/api/auth/login', { email, password });
    expect(response.status).toBe(200);
    expect(response.body.user.email).toBe(email);
    expect((await client.get('/api/auth/me')).status).toBe(200);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const { email } = await signUp(new TestClient(app.baseUrl));
    const wrongPassword = await new TestClient(app.baseUrl).post('/api/auth/login', {
      email,
      password: 'definitely-not-it',
    });
    const unknownEmail = await new TestClient(app.baseUrl).post('/api/auth/login', {
      email: uniqueEmail(),
      password: 'definitely-not-it',
    });
    for (const response of [wrongPassword, unknownEmail]) {
      expect(response.status).toBe(401);
      expectErrorShape(response.body, 'INVALID_CREDENTIALS');
      expect(response.setCookies).toHaveLength(0);
    }
    expect(wrongPassword.body.error.message).toBe(unknownEmail.body.error.message);
  });

  it('replaces the previous session of the same browser', async () => {
    const client = new TestClient(app.baseUrl);
    const { email, password, userId } = await signUp(client);
    const firstToken = client.cookies.get(COOKIE)!;

    await client.post('/api/auth/login', { email, password });
    const secondToken = client.cookies.get(COOKIE)!;
    expect(secondToken).not.toBe(firstToken);

    const { rows } = await owner.query('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1', [userId]);
    expect(rows[0].n).toBe(1);

    const stale = new TestClient(app.baseUrl);
    stale.cookies.set(COOKIE, firstToken);
    expect((await stale.get('/api/auth/me')).status).toBe(401);
  });
});

describe('sessions', () => {
  it('rejects a request with no cookie', async () => {
    const response = await new TestClient(app.baseUrl).get('/api/auth/me');
    expect(response.status).toBe(401);
    expectErrorShape(response.body, 'UNAUTHORIZED');
  });

  it.each([
    ['garbage', 'not-a-token'],
    ['a well-formed token that was never issued', 'A'.repeat(43)],
    ['an injection attempt', "x' OR '1'='1"],
  ])('rejects %s', async (_label, value) => {
    const client = new TestClient(app.baseUrl);
    client.cookies.set(COOKIE, value);
    expect((await client.get('/api/auth/me')).status).toBe(401);
  });

  it('logout revokes the session on the server, not just in the browser', async () => {
    const client = new TestClient(app.baseUrl);
    const { userId } = await signUp(client);
    const token = client.cookies.get(COOKIE)!;

    const logout = await client.post('/api/auth/logout');
    expect(logout.status).toBe(204);
    expect(client.cookies.has(COOKIE)).toBe(false);

    // Someone who copied the cookie before logout gets nothing.
    const thief = new TestClient(app.baseUrl);
    thief.cookies.set(COOKIE, token);
    expect((await thief.get('/api/auth/me')).status).toBe(401);

    const { rows } = await owner.query('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1', [userId]);
    expect(rows[0].n).toBe(0);
  });

  it('logout leaves the user\'s other sessions alone', async () => {
    const laptop = new TestClient(app.baseUrl);
    const { email, password } = await signUp(laptop);
    const phone = new TestClient(app.baseUrl);
    await phone.post('/api/auth/login', { email, password });

    await laptop.post('/api/auth/logout');
    expect((await laptop.get('/api/auth/me')).status).toBe(401);
    expect((await phone.get('/api/auth/me')).status).toBe(200);
  });

  it('logout without a session still succeeds', async () => {
    expect((await new TestClient(app.baseUrl).post('/api/auth/logout')).status).toBe(204);
  });

  it('rejects an expired session', async () => {
    const client = new TestClient(app.baseUrl);
    const { userId } = await signUp(client);
    await owner.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1", [userId]);
    expect((await client.get('/api/auth/me')).status).toBe(401);
  });

  it('ends every session when the account row is removed', async () => {
    const client = new TestClient(app.baseUrl);
    const { userId } = await signUp(client);
    await owner.query('DELETE FROM users WHERE id = $1', [userId]);
    expect((await client.get('/api/auth/me')).status).toBe(401);
  });
});

describe('rate limits', () => {
  it('limits attempts per client address', async () => {
    const limited = await startApp({ authRateLimit: { max: 3, windowSeconds: 60 } });
    try {
      const statuses: number[] = [];
      let last: any;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        last = await new TestClient(limited.baseUrl).post('/api/auth/login', {
          email: uniqueEmail(),
          password: 'definitely-not-it',
        });
        statuses.push(last.status);
      }
      expect(statuses).toEqual([401, 401, 401, 429, 429]);
      expectErrorShape(last.body, 'RATE_LIMITED');
      expect(last.headers.get('retry-after')).toMatch(/^\d+$/);
    } finally {
      await limited.close();
    }
  });

  it('limits guesses against one email even when they come from many addresses', async () => {
    const { email } = await signUp(new TestClient(app.baseUrl));
    // trustProxy lets the test present a different client address per request, so the
    // per-address limit never fires and only the per-email limit can.
    const limited = await startApp({ authRateLimit: { max: 3, windowSeconds: 60 }, trustProxy: 1 });
    try {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const response = await new TestClient(limited.baseUrl).post(
          '/api/auth/login',
          { email: ` ${email.toUpperCase()}`, password: 'definitely-not-it' },
          { 'x-forwarded-for': `10.0.0.${attempt + 1}` },
        );
        statuses.push(response.status);
      }
      expect(statuses).toEqual([401, 401, 401, 429, 429]);

      const someoneElse = await new TestClient(limited.baseUrl).post(
        '/api/auth/login',
        { email: uniqueEmail(), password: 'definitely-not-it' },
        { 'x-forwarded-for': '10.0.0.99' },
      );
      expect(someoneElse.status).toBe(401);
    } finally {
      await limited.close();
    }
  });

  it('counts an email padded with whitespace against the same account', async () => {
    // The login schema trims before it checks the length, so the limiter must too:
    // otherwise padding past 254 characters would dodge the per-email count.
    const { email } = await signUp(new TestClient(app.baseUrl));
    const limited = await startApp({ authRateLimit: { max: 3, windowSeconds: 60 }, trustProxy: 1 });
    try {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const padded = `${' '.repeat(300 + attempt)}${email}\t`;
        const response = await new TestClient(limited.baseUrl).post(
          '/api/auth/login',
          { email: padded, password: 'definitely-not-it' },
          { 'x-forwarded-for': `10.0.2.${attempt + 1}` },
        );
        statuses.push(response.status);
      }
      expect(statuses).toEqual([401, 401, 401, 429, 429]);
    } finally {
      await limited.close();
    }
  });

  it('does not count successful logins against the email', async () => {
    const { email, password } = await signUp(new TestClient(app.baseUrl));
    const limited = await startApp({ authRateLimit: { max: 3, windowSeconds: 60 }, trustProxy: 1 });
    try {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const response = await new TestClient(limited.baseUrl).post(
          '/api/auth/login',
          { email, password },
          { 'x-forwarded-for': `10.0.1.${attempt + 1}` },
        );
        statuses.push(response.status);
      }
      expect(statuses).toEqual([200, 200, 200, 200, 200]);
    } finally {
      await limited.close();
    }
  });
});

describe('request hardening', () => {
  it('refuses state-changing requests from another origin', async () => {
    const response = await new TestClient(app.baseUrl).post(
      '/api/auth/login',
      { email: uniqueEmail(), password: VALID_PASSWORD },
      { origin: 'https://evil.example' },
    );
    expect(response.status).toBe(403);
    expectErrorShape(response.body, 'FORBIDDEN_ORIGIN');
  });

  it('refuses requests a browser marks as cross-site', async () => {
    const response = await new TestClient(app.baseUrl).post(
      '/api/auth/logout',
      {},
      { 'sec-fetch-site': 'cross-site' },
    );
    expect(response.status).toBe(403);
  });

  it('accepts the configured web origin and sends CORS headers only to it', async () => {
    const allowed = await new TestClient(app.baseUrl).post(
      '/api/auth/login',
      { email: uniqueEmail(), password: VALID_PASSWORD },
      { origin: WEB_ORIGIN },
    );
    expect(allowed.status).toBe(401);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(WEB_ORIGIN);
    expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');

    const other = await new TestClient(app.baseUrl).get('/api/health', { origin: 'https://evil.example' });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('sends security headers and forbids caching', async () => {
    const response = await new TestClient(app.baseUrl).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(response.headers.get('x-powered-by')).toBeNull();
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(response.headers.get('strict-transport-security')).toContain('max-age=');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('uses the one error shape for unknown routes, bad JSON and oversized bodies', async () => {
    const client = new TestClient(app.baseUrl);

    const missing = await client.get('/api/nope');
    expect(missing.status).toBe(404);
    expectErrorShape(missing.body, 'NOT_FOUND');
    expect(missing.body.error.requestId).toBe(missing.headers.get('x-request-id'));

    const badJson = await client.request('POST', '/api/auth/login', { raw: '{"email": ' });
    expect(badJson.status).toBe(400);
    expectErrorShape(badJson.body, 'INVALID_JSON');

    const huge = await client.request('POST', '/api/auth/login', {
      raw: JSON.stringify({ email: 'a@example.com', password: 'x'.repeat(200_000) }),
    });
    expect(huge.status).toBe(413);
    expectErrorShape(huge.body, 'PAYLOAD_TOO_LARGE');
  });

  it('answers an unreadable compressed body with 400, not 500', async () => {
    const response = await new TestClient(app.baseUrl).request('POST', '/api/auth/login', {
      raw: 'this is not gzip',
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    });
    expect(response.status).toBe(400);
    expectErrorShape(response.body, 'VALIDATION_ERROR');
  });

  it('accepts the session cookie only under its exact name', async () => {
    const client = new TestClient(app.baseUrl);
    await signUp(client);
    const [name, token] = [...client.cookies][0]!;
    const bare = new TestClient(app.baseUrl);
    // U+00A0 is whitespace to String.trim() but not to the cookie grammar.
    const lookalike = await bare.get('/api/auth/me', { cookie: ` ${name}=${token}` });
    expect(lookalike.status).toBe(401);
    // A malformed cookie with the right name must not hide the real one after it.
    const shadowed = await bare.get('/api/auth/me', { cookie: `${name}=garbage; ${name}=${token}` });
    expect(shadowed.status).toBe(200);
  });

  it('ignores a form-encoded body instead of parsing it', async () => {
    const response = await new TestClient(app.baseUrl).request('POST', '/api/auth/login', {
      raw: `email=${encodeURIComponent('a@example.com')}&password=${VALID_PASSWORD}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(response.status).toBe(400);
    expectErrorShape(response.body, 'VALIDATION_ERROR');
  });
});
