// Write protection (src/middleware/requestSecurity.js, ARCHITECTURE §15):
// Origin/Referer allowlist, JSON-only writes, signed double-submit CSRF token.
// Small Express apps, no database.
import { randomUUID } from 'node:crypto';
import express from 'express';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createAuthConfig } from '../../../src/auth/config.js';
import { ANONYMOUS_BINDING, issueCsrfToken } from '../../../src/auth/csrf.js';
import { parseCookies } from '../../../src/auth/cookies.js';
import { errorHandler } from '../../../src/middleware/errorHandler.js';
import {
  csrfCheck,
  isWrite,
  jsonOnly,
  originCheck,
} from '../../../src/middleware/requestSecurity.js';

const ORIGIN = 'http://localhost:8080';
const SECOND = 'https://roadtrack.example.com';
const logger = pino({ level: 'silent' });
const auth = createAuthConfig({
  jwtSecret: 'unit-test-session-secret-0123456789abcdef',
  production: false,
  allowedOrigins: [ORIGIN, SECOND],
});

const echo = (_req, res) => res.json({ ok: true });

function originApp() {
  const app = express();
  app.use(originCheck(auth.allowedOrigins));
  app.all('/x', echo);
  app.use(errorHandler({ logger }));
  return app;
}

function jsonApp() {
  const app = express();
  app.use(jsonOnly());
  app.all('/x', echo);
  app.use(errorHandler({ logger }));
  return app;
}

/** csrfCheck with a fake session: header X-Test-Jti makes the request "signed in". */
function csrfApp() {
  const app = express();
  app.use((req, _res, next) => {
    req.cookies = parseCookies(req.get('cookie'));
    const jti = req.get('x-test-jti');
    req.session = jti ? { jti } : null;
    next();
  });
  app.use(csrfCheck({ auth }));
  app.all('/x', echo);
  app.use(errorHandler({ logger }));
  return app;
}

describe('isWrite', () => {
  it.each(['GET', 'HEAD', 'OPTIONS'])('%s is safe', (method) => {
    expect(isWrite({ method })).toBe(false);
  });
  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'PROPFIND'])('%s is a write', (method) => {
    expect(isWrite({ method })).toBe(true);
  });
});

describe('originCheck', () => {
  const app = originApp();

  it.each(['post', 'put', 'patch', 'delete'])('%s with an allowed Origin passes', async (m) => {
    const res = await request(app)[m]('/x').set('Origin', ORIGIN);
    expect(res.status).toBe(200);
  });

  it('accepts every configured origin', async () => {
    expect((await request(app).post('/x').set('Origin', SECOND)).status).toBe(200);
  });

  it('refuses a write without Origin or Referer', async () => {
    const res = await request(app).post('/x');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
    expect(res.body.error.message).toMatch(/Origin missing/);
  });

  it.each([
    ['another site', 'https://evil.example'],
    ['the literal "null"', 'null'],
    ['a different port', 'http://localhost:5173'],
    ['a different scheme', 'https://localhost:8080'],
    ['a trailing slash', `${ORIGIN}/`],
    ['a path', `${ORIGIN}/app`],
    ['a suffix attack', `${ORIGIN}.evil.example`],
    ['an empty value', ''],
  ])('refuses an Origin that is %s', async (_label, origin) => {
    const res = await request(app).post('/x').set('Origin', origin);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('accepts a Referer from an allowed origin when Origin is absent', async () => {
    const res = await request(app).post('/x').set('Referer', `${ORIGIN}/packages/1?tab=strip`);
    expect(res.status).toBe(200);
  });

  it.each([
    ['another site', 'https://evil.example/page'],
    ['an unparsable value', 'not a url'],
    ['a look-alike host', 'http://localhost:8080.evil.example/'],
    ['user-info trick', 'http://localhost:8080@evil.example/'],
  ])('refuses a Referer from %s', async (_label, referer) => {
    const res = await request(app).post('/x').set('Referer', referer);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('Origin takes precedence over Referer', async () => {
    const bad = await request(app)
      .post('/x')
      .set('Origin', 'https://evil.example')
      .set('Referer', `${ORIGIN}/`);
    expect(bad.status).toBe(403);
    const good = await request(app)
      .post('/x')
      .set('Origin', ORIGIN)
      .set('Referer', 'https://evil.example/');
    expect(good.status).toBe(200);
  });

  it('does not check safe methods', async () => {
    expect((await request(app).get('/x').set('Origin', 'https://evil.example')).status).toBe(200);
    expect((await request(app).get('/x')).status).toBe(200);
    expect((await request(app).options('/x').set('Origin', 'null')).status).not.toBe(403);
  });
});

describe('jsonOnly', () => {
  const app = jsonApp();

  it.each(['application/json', 'application/json; charset=utf-8', 'Application/JSON'])(
    'accepts %s',
    async (type) => {
      const res = await request(app).post('/x').set('Content-Type', type).send('{}');
      expect(res.status).toBe(200);
    },
  );

  it.each([
    'text/plain',
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=x',
    'application/json-patch+json',
    'text/json',
    'application/jsonx',
  ])('refuses %s with 415', async (type) => {
    const res = await request(app).post('/x').set('Content-Type', type).send('{}');
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('refuses a write without Content-Type', async () => {
    const res = await request(app).delete('/x');
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('does not check safe methods', async () => {
    expect((await request(app).get('/x').set('Content-Type', 'text/plain')).status).toBe(200);
  });
});

describe('csrfCheck', () => {
  const app = csrfApp();
  const jti = randomUUID();
  const sessionToken = issueCsrfToken(auth.csrfKey, jti);
  const anonToken = issueCsrfToken(auth.csrfKey, ANONYMOUS_BINDING);

  // cookie: null sends no CSRF cookie
  const write = (token, { cookie = token, signedIn = true } = {}) => {
    let req = request(app).post('/x');
    if (signedIn) req = req.set('X-Test-Jti', jti);
    if (cookie !== null) req = req.set('Cookie', `rt_csrf=${cookie}`);
    if (token !== undefined) req = req.set('X-CSRF-Token', token);
    return req;
  };

  it('accepts a session-bound token in header and cookie', async () => {
    expect((await write(sessionToken)).status).toBe(200);
  });

  it('accepts an anonymous token when signed out', async () => {
    expect((await write(anonToken, { signedIn: false })).status).toBe(200);
  });

  const refused = async (res) => {
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: {
        code: 'CSRF_TOKEN_INVALID',
        message: 'The security token is missing or out of date. Reload the page and try again.',
      },
    });
  };

  it('refuses a missing header', async () => {
    await refused(await write(undefined, { cookie: sessionToken }));
  });

  it('refuses a missing cookie', async () => {
    await refused(await write(sessionToken, { cookie: null }));
  });

  it('refuses a header that differs from the cookie', async () => {
    await refused(await write(sessionToken, { cookie: issueCsrfToken(auth.csrfKey, jti) }));
  });

  it('refuses an anonymous token for a signed-in request', async () => {
    await refused(await write(anonToken));
  });

  it('refuses a session token when signed out', async () => {
    await refused(await write(sessionToken, { signedIn: false }));
  });

  it('refuses a token of another session', async () => {
    await refused(await write(issueCsrfToken(auth.csrfKey, randomUUID())));
  });

  it('ignores a cookie with a different name (e.g. the production name in development)', async () => {
    const res = await request(app)
      .post('/x')
      .set('X-Test-Jti', jti)
      .set('Cookie', `__Host-rt_csrf=${sessionToken}`)
      .set('X-CSRF-Token', sessionToken);
    await refused(res);
  });

  it('uses the first cookie when the name is repeated', async () => {
    const good = await request(app)
      .post('/x')
      .set('X-Test-Jti', jti)
      .set('Cookie', `rt_csrf=${sessionToken}; rt_csrf=planted`)
      .set('X-CSRF-Token', sessionToken);
    expect(good.status).toBe(200);
    const planted = await request(app)
      .post('/x')
      .set('X-Test-Jti', jti)
      .set('Cookie', `rt_csrf=planted; rt_csrf=${sessionToken}`)
      .set('X-CSRF-Token', sessionToken);
    await refused(planted);
  });

  it('does not check safe methods', async () => {
    expect((await request(app).get('/x').set('X-Test-Jti', jti)).status).toBe(200);
  });
});
