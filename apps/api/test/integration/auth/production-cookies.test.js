// Production cookie names and attributes on the real app (DEC-27): with
// production: true the cookies are __Host-rt_session / __Host-rt_csrf, Secure,
// HttpOnly, SameSite=Strict, Path=/, no Domain. Supertest talks plain HTTP,
// so these tests read the Set-Cookie headers and send Cookie headers by hand
// instead of relying on a cookie jar (which would drop Secure cookies).
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import {
  API,
  Client,
  EMAILS,
  ORIGIN,
  PROD_ORIGIN,
  buildApp,
  cookieNamed,
  getWithCookie,
  setupSeededDatabase,
} from './support.js';

const ME = `${API}/auth/me`;

function expectProductionCookie(cookie) {
  expect(cookie).toBeDefined();
  expect(cookie.attrs.secure).toBe(true);
  expect(cookie.attrs.httponly).toBe(true);
  expect(cookie.attrs.samesite).toBe('Strict');
  expect(cookie.attrs.path).toBe('/');
  expect(cookie.attrs.domain).toBeUndefined();
}

describe.skipIf(!TEST_URL)('production cookies', () => {
  let env;
  let app;

  beforeAll(async () => {
    env = await setupSeededDatabase();
    ({ app } = await buildApp({ prisma: env.prisma, production: true }));
  });

  afterAll(async () => {
    await env?.close();
  });

  const prodClient = () => new Client(app, { origin: PROD_ORIGIN, production: true });

  it('GET /auth/csrf sets __Host-rt_csrf, Secure', async () => {
    const res = await request(app).get(`${API}/auth/csrf`);
    const csrf = cookieNamed(res, '__Host-rt_csrf');
    expectProductionCookie(csrf);
    expect(csrf.value).toBe(res.body.csrfToken);
    expect(cookieNamed(res, 'rt_csrf')).toBeUndefined();
  });

  describe('login', () => {
    let c;
    let res;
    let sessionToken;

    beforeAll(async () => {
      c = prodClient();
      res = await c.login(EMAILS.pm);
      sessionToken = c.session;
    });

    it('succeeds from the configured https origin', () => {
      expect(res.status).toBe(200);
    });

    it('sets __Host-rt_session: Secure, HttpOnly, SameSite=Strict, Path=/, 8 h, no Domain', () => {
      const session = cookieNamed(res, '__Host-rt_session');
      expectProductionCookie(session);
      expect(session.attrs['max-age']).toBe('28800');
      expect(cookieNamed(res, 'rt_session')).toBeUndefined();
    });

    it('sets __Host-rt_csrf to the rotated token', () => {
      const csrf = cookieNamed(res, '__Host-rt_csrf');
      expectProductionCookie(csrf);
      expect(csrf.value).toBe(res.body.csrfToken);
    });

    it('the __Host- session cookie authenticates', async () => {
      const me = await c.me();
      expect(me.status).toBe(200);
      expect(me.body.user.email).toBe(EMAILS.pm);
    });

    it('a cookie without the prefix is ignored (cannot be tossed in from a sibling host)', async () => {
      const me = await getWithCookie(app, ME, `rt_session=${c.session}`);
      expect(me.status).toBe(401);
      // nothing to clear: the request carried no production session cookie
      expect(me.headers['set-cookie']).toBeUndefined();
    });

    it('a CSRF token in an unprefixed cookie is refused', async () => {
      const out = await c.logout({
        headers: { Cookie: `__Host-rt_session=${c.session}; rt_csrf=${c.csrfToken}` },
      });
      expect(out.status).toBe(403);
      expect(out.body.error.code).toBe('CSRF_TOKEN_INVALID');
    });

    it('logout clears __Host-rt_session with Secure and the same attributes', async () => {
      const out = await c.logout();
      expect(out.status).toBe(200);
      const cleared = cookieNamed(out, '__Host-rt_session');
      expectProductionCookie(cleared);
      expect(cleared.cleared).toBe(true);
      expectProductionCookie(cookieNamed(out, '__Host-rt_csrf'));
    });

    it('a stale session is cleared with the __Host- name and Secure', async () => {
      expect(sessionToken.split('.')).toHaveLength(3);
      const stale = await getWithCookie(app, ME, `__Host-rt_session=${sessionToken}`);
      expect(stale.status).toBe(401);
      const cleared = cookieNamed(stale, '__Host-rt_session');
      expectProductionCookie(cleared);
      expect(cleared.cleared).toBe(true);
    });
  });

  it('the development origin is not allowed in this configuration', async () => {
    const c = new Client(app, { origin: ORIGIN, production: true });
    const res = await c.login(EMAILS.pm);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
  });
});
