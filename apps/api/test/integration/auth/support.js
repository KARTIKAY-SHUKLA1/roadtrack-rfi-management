// Shared helpers for the M3 authentication integration tests: a seeded
// database per test file, the real app wired like src/server.js, and a small
// cookie-jar client that behaves like the SPA (fetches a CSRF token, sends
// Origin, JSON and X-CSRF-Token on writes).
import jwt from 'jsonwebtoken';
import pino from 'pino';
import request from 'supertest';
import { createTestDatabase } from '../support/db.js';

export const ORIGIN = 'http://localhost:8080';
export const PROD_ORIGIN = 'https://roadtrack.example.com';
export const SECRET = 'integration-auth-secret-0123456789abcdefghij';
export const PASSWORD = 'roadtrack-dev-only';
export const API = '/api/v1';

export const EMAILS = Object.freeze({
  admin: 'admin@roadtrack.local',
  pm: 'pm@roadtrack.local',
  eng1: 'engineer1@roadtrack.local',
  eng2: 'engineer2@roadtrack.local',
  eng3: 'engineer3@roadtrack.local',
  conAlpha: 'contractor.alpha@roadtrack.local',
  conBeta: 'contractor.beta@roadtrack.local',
});

/**
 * The same database, every statement run as the least-privilege roadtrack_app
 * role. TimeZone=UTC is repeated here because a URL `options` parameter
 * replaces the `-c TimeZone=UTC` that createPrisma passes to the pool (see
 * audit-clock.test.js, which reproduces that defect on its own).
 */
export function asAppRole(url, { pinUtc = true } = {}) {
  const u = new URL(url);
  u.searchParams.set('options', `-c role=roadtrack_app${pinUtc ? ' -c TimeZone=UTC' : ''}`);
  return u.toString();
}

/**
 * A fresh migrated database with the development seed, and a Prisma client
 * that runs as roadtrack_app (like the API in Docker). `db.pool` connects as
 * the owner, for test setup (bumping token_version, deactivating users).
 */
export async function setupSeededDatabase() {
  const { seed } = await import('../../../src/db/seed.js');
  const { createPrisma } = await import('../../../src/db/client.js');
  const db = await createTestDatabase();
  const prisma = createPrisma({ connectionString: asAppRole(db.url), max: 5 });
  await seed({ prisma, password: PASSWORD });
  return {
    db,
    prisma,
    async close() {
      await prisma.$disconnect();
      await db.drop();
    },
  };
}

/** Builds the app like src/server.js does. */
export async function buildApp({
  prisma,
  production = false,
  allowedOrigins,
  loginLimiter,
  now,
  logger = pino({ level: 'silent' }),
}) {
  const { createApp } = await import('../../../src/app.js');
  const { createAuthConfig } = await import('../../../src/auth/config.js');
  const auth = createAuthConfig({
    jwtSecret: SECRET,
    production,
    allowedOrigins: allowedOrigins ?? [production ? PROD_ORIGIN : ORIGIN],
    loginLimiter,
    now,
  });
  const app = createApp({ db: { ping: async () => {} }, prisma, auth, logger });
  return { app, auth };
}

/**
 * Parses the Set-Cookie headers of a response.
 * @returns {Array<{ name: string, value: string, attrs: Record<string, string|true>, raw: string, cleared: boolean }>}
 */
export function setCookies(res) {
  const headers = res.headers['set-cookie'] ?? [];
  return headers.map((raw) => {
    const [pair, ...rest] = raw.split(';');
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const attrs = {};
    for (const part of rest) {
      const i = part.indexOf('=');
      const key = (i === -1 ? part : part.slice(0, i)).trim().toLowerCase();
      attrs[key] = i === -1 ? true : part.slice(i + 1).trim();
    }
    const cleared =
      attrs['max-age'] === '0' ||
      (typeof attrs.expires === 'string' && Date.parse(attrs.expires) <= Date.now());
    return { name, value, attrs, raw, cleared };
  });
}

export const cookieNamed = (res, name) => setCookies(res).find((c) => c.name === name);

/** A browser-like client: a cookie jar plus the CSRF token the SPA keeps in memory. */
export class Client {
  constructor(app, { origin = ORIGIN, production = false, ip } = {}) {
    this.app = app;
    this.origin = origin;
    this.ip = ip;
    this.sessionName = production ? '__Host-rt_session' : 'rt_session';
    this.csrfName = production ? '__Host-rt_csrf' : 'rt_csrf';
    this.jar = new Map();
    this.csrfToken = undefined;
  }

  get session() {
    return this.jar.get(this.sessionName);
  }

  cookieHeader() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  absorb(res) {
    for (const c of setCookies(res)) {
      if (c.cleared) this.jar.delete(c.name);
      else this.jar.set(c.name, c.value);
    }
    return res;
  }

  prepare(req, headers) {
    if (this.jar.size > 0) req.set('Cookie', this.cookieHeader());
    if (this.ip !== undefined) req.set('X-Forwarded-For', this.ip);
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req;
  }

  async get(path, headers = {}) {
    return this.absorb(await this.prepare(request(this.app).get(path), headers));
  }

  /** A write as the SPA sends it; override any header via `headers`, or csrf: null to omit it. */
  async write(method, path, body = {}, { headers = {}, csrf = this.csrfToken } = {}) {
    const req = request(this.app)[method](path);
    req.set('Origin', this.origin).set('Content-Type', 'application/json');
    if (csrf !== null && csrf !== undefined) req.set('X-CSRF-Token', csrf);
    this.prepare(req, headers);
    return this.absorb(await req.send(JSON.stringify(body)));
  }

  post(path, body, options) {
    return this.write('post', path, body, options);
  }

  put(path, body, options) {
    return this.write('put', path, body, options);
  }

  patch(path, body, options) {
    return this.write('patch', path, body, options);
  }

  async fetchCsrf() {
    const res = await this.get(`${API}/auth/csrf`);
    this.csrfToken = res.body.csrfToken;
    return res;
  }

  async login(email, password = PASSWORD, options = {}) {
    if (this.csrfToken === undefined) await this.fetchCsrf();
    const res = await this.post(`${API}/auth/login`, { email, password }, options);
    if (res.status === 200) this.csrfToken = res.body.csrfToken;
    return res;
  }

  async logout(options = {}) {
    const res = await this.post(`${API}/auth/logout`, {}, options);
    if (res.status === 200) this.csrfToken = res.body.csrfToken;
    return res;
  }

  me() {
    return this.get(`${API}/auth/me`);
  }
}

/** Logs in and fails loudly if it did not work. */
export async function signedIn(app, email, options = {}) {
  const client = new Client(app, options);
  const res = await client.login(email);
  if (res.status !== 200) {
    throw new Error(`login as ${email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return client;
}

/** Internal user fields that no response may carry. */
export const RESPONSE_INTERNALS = Object.freeze(['tokenVersion', 'token_version', 'isActive']);

/** Signs a raw JWT payload with the test secret (HS256 unless overridden). */
export const signRaw = (payload, { secret = SECRET, ...options } = {}) =>
  jwt.sign(payload, secret, { algorithm: 'HS256', ...options });

/** Sends a GET with only the given cookie string. */
export const getWithCookie = (app, path, cookie) => request(app).get(path).set('Cookie', cookie);

/**
 * Throws if `text` contains the password, a password-hash field or a bcrypt
 * hash. Responses also pass extra: RESPONSE_INTERNALS.
 */
export function assertNoSecrets(text, extra = []) {
  const forbidden = [PASSWORD, 'passwordHash', 'password_hash', ...extra];
  for (const needle of forbidden) {
    if (text.includes(needle)) throw new Error(`found forbidden text ${needle}`);
  }
  if (/\$2[aby]\$\d\d\$/.test(text)) throw new Error('found a bcrypt hash');
}
