// Write protection on the real app (ARCHITECTURE §15 "CSRF"): Origin/Referer
// allowlist, JSON-only writes (415) and the signed double-submit token, bound
// to the session (or "anonymous" before login) and rotated at login.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import {
  API,
  Client,
  EMAILS,
  ORIGIN,
  PASSWORD,
  buildApp,
  cookieNamed,
  setupSeededDatabase,
  signedIn,
} from './support.js';

const LOGIN = `${API}/auth/login`;
const LOGOUT = `${API}/auth/logout`;
const CSRF = `${API}/auth/csrf`;
const CSRF_INVALID = {
  error: {
    code: 'CSRF_TOKEN_INVALID',
    message: 'The security token is missing or out of date. Reload the page and try again.',
  },
};

describe.skipIf(!TEST_URL)('CSRF, Origin and Content-Type checks', () => {
  let env;
  let app;
  const creds = { email: EMAILS.pm, password: PASSWORD };

  beforeAll(async () => {
    env = await setupSeededDatabase();
    ({ app } = await buildApp({ prisma: env.prisma }));
  });

  afterAll(async () => {
    await env?.close();
  });

  /** A raw login POST with full control over every header. */
  function rawLogin({ origin, referer, type = 'application/json', cookie, token, body = creds }) {
    const req = request(app).post(LOGIN);
    if (origin !== undefined) req.set('Origin', origin);
    if (referer !== undefined) req.set('Referer', referer);
    if (type !== undefined) req.set('Content-Type', type);
    if (cookie !== undefined) req.set('Cookie', cookie);
    if (token !== undefined) req.set('X-CSRF-Token', token);
    return req.send(typeof body === 'string' ? body : JSON.stringify(body));
  }

  async function anonymousToken() {
    const c = new Client(app);
    await c.fetchCsrf();
    return { token: c.csrfToken, cookie: `rt_csrf=${c.csrfToken}` };
  }

  describe('GET /auth/csrf', () => {
    it('returns a token in the body and the same token in an HttpOnly cookie', async () => {
      const res = await request(app).get(CSRF);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body)).toEqual(['csrfToken']);
      const cookie = cookieNamed(res, 'rt_csrf');
      expect(cookie.value).toBe(res.body.csrfToken);
      expect(cookie.attrs.httponly).toBe(true);
      expect(cookie.attrs.samesite).toBe('Strict');
      expect(cookie.attrs.path).toBe('/');
      expect(cookie.attrs['max-age']).toBe('28800');
      expect(cookie.attrs.secure).toBeUndefined();
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('issues a different token every time', async () => {
      const a = await request(app).get(CSRF);
      const b = await request(app).get(CSRF);
      expect(a.body.csrfToken).not.toBe(b.body.csrfToken);
    });

    it('signed in: the token is bound to the session and works for its writes', async () => {
      const c = await signedIn(app, EMAILS.eng1);
      await c.fetchCsrf();
      const res = await c.logout();
      expect(res.status).toBe(200);
    });
  });

  describe('the CSRF token', () => {
    it('login with a valid anonymous token succeeds (control)', async () => {
      const { token, cookie } = await anonymousToken();
      const res = await rawLogin({ origin: ORIGIN, cookie, token });
      expect(res.status).toBe(200);
    });

    it('login without the header is refused', async () => {
      const { cookie } = await anonymousToken();
      const res = await rawLogin({ origin: ORIGIN, cookie });
      expect(res.status).toBe(403);
      expect(res.body).toEqual(CSRF_INVALID);
      expect(cookieNamed(res, 'rt_session')).toBeUndefined();
    });

    it('login without the cookie is refused', async () => {
      const { token } = await anonymousToken();
      const res = await rawLogin({ origin: ORIGIN, token });
      expect(res.status).toBe(403);
      expect(res.body).toEqual(CSRF_INVALID);
    });

    it('login with no token at all is refused', async () => {
      const res = await rawLogin({ origin: ORIGIN });
      expect(res.status).toBe(403);
      expect(res.body).toEqual(CSRF_INVALID);
    });

    it('header different from cookie is refused (both genuine tokens)', async () => {
      const a = await anonymousToken();
      const b = await anonymousToken();
      const res = await rawLogin({ origin: ORIGIN, cookie: a.cookie, token: b.token });
      expect(res.status).toBe(403);
      expect(res.body).toEqual(CSRF_INVALID);
    });

    it('a forged token (right shape, wrong MAC) is refused', async () => {
      const { token } = await anonymousToken();
      const forged = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;
      const res = await rawLogin({ origin: ORIGIN, cookie: `rt_csrf=${forged}`, token: forged });
      expect(res.status).toBe(403);
      expect(res.body).toEqual(CSRF_INVALID);
    });

    it('a token from another user’s session is refused', async () => {
      const victim = await signedIn(app, EMAILS.conAlpha);
      const attacker = await signedIn(app, EMAILS.conBeta);
      // victim's session cookie + attacker's own (valid, but differently bound) token
      const res = await victim.logout({
        csrf: attacker.csrfToken,
        headers: { Cookie: `rt_session=${victim.session}; rt_csrf=${attacker.csrfToken}` },
      });
      expect(res.status).toBe(403);
      expect(res.body).toEqual(CSRF_INVALID);
      expect((await victim.me()).status).toBe(200);
    });

    it('a token from another session of the same user is refused', async () => {
      const one = await signedIn(app, EMAILS.eng2);
      const two = await signedIn(app, EMAILS.eng2);
      const res = await one.logout({
        csrf: two.csrfToken,
        headers: { Cookie: `rt_session=${one.session}; rt_csrf=${two.csrfToken}` },
      });
      expect(res.status).toBe(403);
      expect(res.body).toEqual(CSRF_INVALID);
    });

    it('login rotates the token: the pre-login token is refused afterwards, the new one works', async () => {
      const c = new Client(app);
      await c.fetchCsrf();
      const preLogin = c.csrfToken;
      const res = await c.login(EMAILS.eng3);
      expect(res.status).toBe(200);
      expect(res.body.csrfToken).not.toBe(preLogin);
      expect(cookieNamed(res, 'rt_csrf').value).toBe(res.body.csrfToken);

      const reuse = await c.logout({
        csrf: preLogin,
        headers: { Cookie: `rt_session=${c.session}; rt_csrf=${preLogin}` },
      });
      expect(reuse.status).toBe(403);
      expect(reuse.body).toEqual(CSRF_INVALID);
      expect((await c.me()).status).toBe(200);

      const ok = await c.logout();
      expect(ok.status).toBe(200);
    });

    it('a token planted before login (session fixation style) is useless afterwards', async () => {
      // attacker obtains an anonymous token and gets it into the victim's jar
      const { token } = await anonymousToken();
      const victim = new Client(app);
      victim.jar.set('rt_csrf', token);
      victim.csrfToken = token;
      const login = await victim.login(EMAILS.admin);
      expect(login.status).toBe(200);
      // the server replaced the cookie; the planted token no longer authorises writes
      expect(victim.jar.get('rt_csrf')).not.toBe(token);
      const res = await victim.logout({
        csrf: token,
        headers: { Cookie: `rt_session=${victim.session}; rt_csrf=${token}` },
      });
      expect(res.status).toBe(403);
    });

    it('login while already signed in needs the current session’s token', async () => {
      const c = await signedIn(app, EMAILS.pm);
      const { token } = await anonymousToken();
      const withAnon = await c.post(LOGIN, creds, {
        csrf: token,
        headers: { Cookie: `rt_session=${c.session}; rt_csrf=${token}` },
      });
      expect(withAnon.status).toBe(403);
      const withSession = await c.post(LOGIN, creds);
      expect(withSession.status).toBe(200);
    });

    it('login with a stale (revoked) session cookie works with an anonymous token', async () => {
      const c = await signedIn(app, EMAILS.eng1);
      const other = await signedIn(app, EMAILS.eng1);
      await other.logout(); // revokes c's session
      await c.fetchCsrf(); // anonymous, since c's session is no longer valid
      const res = await c.login(EMAILS.eng1);
      expect(res.status).toBe(200);
      expect((await c.me()).status).toBe(200);
    });
  });

  describe('Origin / Referer', () => {
    let good;
    beforeAll(async () => {
      good = await anonymousToken();
    });

    const refusedOrigin = (res) => {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
      expect(cookieNamed(res, 'rt_session')).toBeUndefined();
    };

    it('a write with neither Origin nor Referer is refused', async () => {
      const res = await rawLogin({ cookie: good.cookie, token: good.token });
      refusedOrigin(res);
      expect(res.body.error.message).toMatch(/Origin missing/);
    });

    it('a foreign Origin is refused', async () => {
      refusedOrigin(
        await rawLogin({ origin: 'https://evil.example', cookie: good.cookie, token: good.token }),
      );
    });

    it('Origin "null" (sandboxed frame, file://) is refused', async () => {
      refusedOrigin(await rawLogin({ origin: 'null', cookie: good.cookie, token: good.token }));
    });

    it('an allowed origin on another port or scheme is refused', async () => {
      refusedOrigin(
        await rawLogin({ origin: 'http://localhost:5173', cookie: good.cookie, token: good.token }),
      );
      refusedOrigin(
        await rawLogin({
          origin: 'https://localhost:8080',
          cookie: good.cookie,
          token: good.token,
        }),
      );
    });

    it('Referer only, from the allowed origin, is accepted', async () => {
      const { token, cookie } = await anonymousToken();
      const res = await rawLogin({ referer: `${ORIGIN}/login?next=%2F`, cookie, token });
      expect(res.status).toBe(200);
      expect(cookieNamed(res, 'rt_session')).toBeDefined();
    });

    it('Referer only, from another site, is refused', async () => {
      refusedOrigin(
        await rawLogin({
          referer: 'https://evil.example/x',
          cookie: good.cookie,
          token: good.token,
        }),
      );
    });

    it('a foreign Origin is refused even with an allowed Referer', async () => {
      refusedOrigin(
        await rawLogin({
          origin: 'https://evil.example',
          referer: `${ORIGIN}/`,
          cookie: good.cookie,
          token: good.token,
        }),
      );
    });

    it('the Origin check runs first: a foreign form post gets 403, not 415', async () => {
      const res = await rawLogin({
        origin: 'https://evil.example',
        type: 'application/x-www-form-urlencoded',
        body: `email=${EMAILS.pm}&password=${PASSWORD}`,
      });
      refusedOrigin(res);
    });

    it('applies to logout and to unknown routes too', async () => {
      const c = await signedIn(app, EMAILS.eng3);
      const res = await c.logout({ headers: { Origin: 'https://evil.example' } });
      refusedOrigin(res);
      expect((await c.me()).status).toBe(200);
      const unknown = await request(app)
        .post(`${API}/nope`)
        .set('Origin', 'https://evil.example')
        .set('Content-Type', 'application/json')
        .send('{}');
      expect(unknown.status).toBe(403);
    });

    it.each(['put', 'patch', 'delete'])('%s writes are checked too', async (method) => {
      const agent = request(app);
      const res = await agent[method](LOGIN)
        .set('Origin', 'https://evil.example')
        .set('Content-Type', 'application/json')
        .send('{}');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
    });

    it('reads are not checked', async () => {
      const res = await request(app).get(CSRF).set('Origin', 'https://evil.example');
      expect(res.status).toBe(200);
    });
  });

  describe('Content-Type (415)', () => {
    it.each([
      ['text/plain', JSON.stringify(creds)],
      ['application/x-www-form-urlencoded', `email=${EMAILS.pm}&password=${PASSWORD}`],
      ['multipart/form-data; boundary=xyz', '--xyz--'],
    ])('login as %s is refused with 415 and no session', async (type, body) => {
      const { token, cookie } = await anonymousToken();
      const res = await rawLogin({ origin: ORIGIN, type, body, cookie, token });
      expect(res.status).toBe(415);
      expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
      expect(cookieNamed(res, 'rt_session')).toBeUndefined();
    });

    it('a write without Content-Type is refused with 415', async () => {
      const res = await request(app).post(LOGOUT).set('Origin', ORIGIN);
      expect(res.status).toBe(415);
      expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    });

    it('415 is decided before the CSRF check', async () => {
      const res = await rawLogin({ origin: ORIGIN, type: 'text/plain' });
      expect(res.status).toBe(415);
    });

    it('logout as text/plain is refused and the session survives', async () => {
      const c = await signedIn(app, EMAILS.admin);
      const res = await c.logout({ headers: { 'Content-Type': 'text/plain' } });
      expect(res.status).toBe(415);
      expect((await c.me()).status).toBe(200);
    });

    it('application/json with a charset is accepted', async () => {
      const { token, cookie } = await anonymousToken();
      const res = await rawLogin({
        origin: ORIGIN,
        type: 'application/json; charset=utf-8',
        cookie,
        token,
      });
      expect(res.status).toBe(200);
    });
  });
});
