// POST /api/v1/auth/login against a real PostgreSQL (ARCHITECTURE §15):
// success, cookies, the identical 401 for every credential failure, strict
// input validation, audit row, no secrets in responses. Production cookie
// names and rate limiting have their own files.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import {
  API,
  Client,
  EMAILS,
  ORIGIN,
  PASSWORD,
  RESPONSE_INTERNALS,
  assertNoSecrets,
  buildApp,
  cookieNamed,
  setupSeededDatabase,
} from './support.js';

const LOGIN = `${API}/auth/login`;
// Whole seconds, so expiresAt is exactly NOW + 8 h.
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);
const INVALID = {
  error: { code: 'INVALID_CREDENTIALS', message: 'The e-mail address or password is incorrect.' },
};

describe.skipIf(!TEST_URL)('POST /auth/login', () => {
  let env;
  let app;
  let ids;

  beforeAll(async () => {
    env = await setupSeededDatabase();
    ({ app } = await buildApp({ prisma: env.prisma, now: () => NOW }));
    const { rows: users } = await env.db.pool.query('SELECT id, email, company_id FROM app_user');
    const { rows: pkgs } = await env.db.pool.query('SELECT id, code FROM package');
    ids = {
      user: Object.fromEntries(users.map((u) => [u.email, u])),
      pkg: Object.fromEntries(pkgs.map((p) => [p.code, p.id])),
    };
  });

  afterAll(async () => {
    await env?.close();
  });

  /** A fresh client per attempt, each from its own IP so the rate limiter stays out of the way. */
  let ipCounter = 0;
  const client = () => new Client(app, { ip: `10.20.0.${(ipCounter += 1)}` });

  describe('successful login', () => {
    let res;
    let c;

    beforeAll(async () => {
      c = client();
      await c.fetchCsrf();
      res = await c.post(LOGIN, { email: EMAILS.eng1, password: PASSWORD });
    });

    it('returns 200 with the public user, a new CSRF token and expiresAt', () => {
      expect(res.status).toBe(200);
      const eng1 = ids.user[EMAILS.eng1];
      expect(res.body.user).toEqual({
        id: eng1.id,
        email: EMAILS.eng1,
        name: 'Esha Engineer',
        role: 'ENGINEER',
        companyId: eng1.company_id,
        packageIds: [ids.pkg['PKG-1'], ids.pkg['PKG-2']].sort((a, b) => a - b),
      });
      expect(Object.keys(res.body).sort()).toEqual(['csrfToken', 'expiresAt', 'user']);
      expect(res.body.csrfToken).toMatch(/^v1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
      expect(res.body.expiresAt).toBe(new Date(NOW.getTime() + 8 * 3600 * 1000).toISOString());
    });

    it('sets the session cookie: HttpOnly, SameSite=Strict, Path=/, 8 h, not Secure, no Domain', () => {
      const session = cookieNamed(res, 'rt_session');
      expect(session).toBeDefined();
      expect(session.value.split('.')).toHaveLength(3);
      expect(session.attrs.httponly).toBe(true);
      expect(session.attrs.samesite).toBe('Strict');
      expect(session.attrs.path).toBe('/');
      expect(session.attrs['max-age']).toBe('28800');
      expect(session.attrs.secure).toBeUndefined();
      expect(session.attrs.domain).toBeUndefined();
      const expires = Date.parse(session.attrs.expires);
      expect(Math.abs(expires - (Date.now() + 28_800_000))).toBeLessThan(60_000);
    });

    it('sets the CSRF cookie to the token in the body, with the same attributes', () => {
      const csrf = cookieNamed(res, 'rt_csrf');
      expect(csrf.value).toBe(res.body.csrfToken);
      expect(csrf.attrs.httponly).toBe(true);
      expect(csrf.attrs.samesite).toBe('Strict');
      expect(csrf.attrs.path).toBe('/');
      expect(csrf.attrs['max-age']).toBe('28800');
      expect(csrf.attrs.secure).toBeUndefined();
    });

    it('the session works for /auth/me', async () => {
      const me = await c.me();
      expect(me.status).toBe(200);
      expect(me.body).toEqual({ user: res.body.user });
    });

    it('is not cacheable', () => {
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('never returns the password, its hash or internal fields', () => {
      assertNoSecrets(res.text, RESPONSE_INTERNALS);
      expect(res.text).not.toContain('passwordHash');
    });
  });

  it('normalises the e-mail (trim, lower case)', async () => {
    const res = await client().login('  Engineer2@RoadTrack.LOCAL ');
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(EMAILS.eng2);
  });

  it('every seeded user can sign in with the development password', async () => {
    for (const email of Object.values(EMAILS)) {
      const res = await client().login(email);
      expect(res.status, email).toBe(200);
    }
  });

  describe('credential failures: one answer for all', () => {
    it('wrong password → 401 INVALID_CREDENTIALS, no session cookie', async () => {
      const res = await client().login(EMAILS.pm, 'wrong-password');
      expect(res.status).toBe(401);
      expect(res.body).toEqual(INVALID);
      expect(cookieNamed(res, 'rt_session')).toBeUndefined();
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('unknown e-mail → exactly the same status and body as a wrong password', async () => {
      const wrong = await client().login(EMAILS.pm, 'wrong-password');
      const unknown = await client().login('nobody@roadtrack.local', 'wrong-password');
      expect(unknown.status).toBe(wrong.status);
      expect(unknown.body).toEqual(wrong.body);
      expect(Object.keys(unknown.headers).sort()).toEqual(Object.keys(wrong.headers).sort());
    });

    it('password with a different case is wrong', async () => {
      const res = await client().login(EMAILS.pm, PASSWORD.toUpperCase());
      expect(res.body).toEqual(INVALID);
    });

    it('password with surrounding whitespace is wrong (passwords are not trimmed)', async () => {
      const res = await client().login(EMAILS.pm, ` ${PASSWORD} `);
      expect(res.body).toEqual(INVALID);
    });

    it('an inactive user is refused with the same answer, even with the right password', async () => {
      await env.db.pool.query('UPDATE app_user SET is_active = false WHERE email = $1', [
        EMAILS.conBeta,
      ]);
      try {
        const res = await client().login(EMAILS.conBeta);
        expect(res.status).toBe(401);
        expect(res.body).toEqual(INVALID);
        expect(cookieNamed(res, 'rt_session')).toBeUndefined();
      } finally {
        await env.db.pool.query('UPDATE app_user SET is_active = true WHERE email = $1', [
          EMAILS.conBeta,
        ]);
      }
    });

    it('a failed login writes no audit row', async () => {
      const before = await env.db.pool.query(
        "SELECT count(*)::int AS n FROM audit_log WHERE action LIKE 'auth.%'",
      );
      await client().login(EMAILS.admin, 'nope');
      await client().login('ghost@roadtrack.local', 'nope');
      const after = await env.db.pool.query(
        "SELECT count(*)::int AS n FROM audit_log WHERE action LIKE 'auth.%'",
      );
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });
  });

  describe('input validation (400 VALIDATION, strict)', () => {
    const post = async (body) => {
      const c = client();
      await c.fetchCsrf();
      return c.post(LOGIN, body);
    };

    it.each([
      ['an empty body', {}],
      ['no password', { email: EMAILS.admin }],
      ['no e-mail', { password: PASSWORD }],
      ['an empty password', { email: EMAILS.admin, password: '' }],
      ['an empty e-mail', { email: '', password: PASSWORD }],
      ['an e-mail that is not an address', { email: 'admin', password: PASSWORD }],
      ['a numeric e-mail', { email: 42, password: PASSWORD }],
      ['an array password', { email: EMAILS.admin, password: [PASSWORD] }],
      ['an object e-mail', { email: { $ne: null }, password: PASSWORD }],
      ['a null password', { email: EMAILS.admin, password: null }],
      ['a too-long password', { email: EMAILS.admin, password: 'x'.repeat(1025) }],
      ['a too-long e-mail', { email: `${'a'.repeat(250)}@x.io`, password: PASSWORD }],
    ])('%s', async (_label, body) => {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
      expect(Array.isArray(res.body.error.details.issues)).toBe(true);
      expect(cookieNamed(res, 'rt_session')).toBeUndefined();
    });

    it.each([
      ['role', { role: 'ADMIN' }],
      ['companyId', { companyId: 1 }],
      ['isActive', { isActive: true }],
      ['tokenVersion', { tokenVersion: 0 }],
      ['id', { id: '00000000-0000-0000-0000-000000000000' }],
      ['packageIds', { packageIds: [1, 2] }],
      ['__proto__', JSON.parse('{"__proto__": {"role": "ADMIN"}}')],
    ])('an unknown field (%s) is refused even with valid credentials', async (_label, extra) => {
      const res = await post({ email: EMAILS.conAlpha, password: PASSWORD, ...extra });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
      expect(cookieNamed(res, 'rt_session')).toBeUndefined();
    });

    it('a JSON array body is refused', async () => {
      const res = await post([{ email: EMAILS.admin, password: PASSWORD }]);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    });

    it('validation errors never echo the submitted password', async () => {
      const res = await post({ email: 'not-an-email', password: 'Sup3r-secret-value', extra: 1 });
      expect(res.status).toBe(400);
      expect(res.text).not.toContain('Sup3r-secret-value');
      expect(res.text).not.toContain('not-an-email');
    });

    it('a malformed JSON body → 400 INVALID_JSON', async () => {
      const c = client();
      await c.fetchCsrf();
      const res = await request(app)
        .post(LOGIN)
        .set('Origin', ORIGIN)
        .set('Content-Type', 'application/json')
        .set('Cookie', c.cookieHeader())
        .set('X-CSRF-Token', c.csrfToken)
        .send('{"email": "admin@roadtrack.local", "password": ');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_JSON');
      expect(cookieNamed(res, 'rt_session')).toBeUndefined();
    });
  });

  describe('audit', () => {
    it('writes one auth.login row with actor, role, entity and request id', async () => {
      const c = client();
      await c.fetchCsrf();
      const res = await c.post(
        LOGIN,
        { email: EMAILS.conAlpha, password: PASSWORD },
        { headers: { 'X-Request-Id': 'login-audit-req-1' } },
      );
      expect(res.status).toBe(200);
      expect(res.headers['x-request-id']).toBe('login-audit-req-1');
      const { rows } = await env.db.pool.query(
        "SELECT * FROM audit_log WHERE action = 'auth.login' AND request_id = 'login-audit-req-1'",
      );
      expect(rows).toHaveLength(1);
      const row = rows[0];
      const user = ids.user[EMAILS.conAlpha];
      expect(row).toMatchObject({
        entity_type: 'user',
        entity_id: user.id,
        action: 'auth.login',
        actor_id: user.id,
        actor_role: 'CONTRACTOR',
        request_id: 'login-audit-req-1',
        old_value: null,
        new_value: null,
        reason: null,
      });
      expect(row.created_at.toISOString()).toBe(NOW.toISOString());
    });

    it('no audit row anywhere contains a password or a hash', async () => {
      const { rows } = await env.db.pool.query('SELECT * FROM audit_log');
      expect(rows.length).toBeGreaterThan(0);
      assertNoSecrets(JSON.stringify(rows));
    });
  });
});
