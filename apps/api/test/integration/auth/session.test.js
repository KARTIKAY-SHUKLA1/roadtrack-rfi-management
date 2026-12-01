// The session middleware against a real PostgreSQL (ARCHITECTURE §15): JWT
// verification (expiry, signature, algorithm, exact claims) and the per-request
// re-check of the user row (exists, active, same role, same token_version).
// Every failure means "signed out": /auth/me answers 401 and clears the cookie.
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import {
  API,
  Client,
  EMAILS,
  SECRET,
  buildApp,
  cookieNamed,
  getWithCookie,
  setupSeededDatabase,
  signRaw,
  signedIn,
} from './support.js';

const ME = `${API}/auth/me`;
const UNAUTHENTICATED = {
  error: { code: 'UNAUTHENTICATED', message: 'You are not signed in, or your session has ended.' },
};
const EIGHT_HOURS = 8 * 3600;

/** A movable clock for the app (session signing and verification). */
function movableClock(start) {
  let t = start.getTime();
  return {
    now: () => new Date(t),
    set: (date) => {
      t = date.getTime();
    },
    advanceSeconds: (s) => {
      t += s * 1000;
    },
  };
}

/** Asserts a 401 UNAUTHENTICATED that clears the stale session cookie. */
function expectSignedOutAndCleared(res) {
  expect(res.status).toBe(401);
  expect(res.body).toEqual(UNAUTHENTICATED);
  const cleared = cookieNamed(res, 'rt_session');
  expect(cleared, 'stale session cookie is cleared').toBeDefined();
  expect(cleared.cleared).toBe(true);
  expect(cleared.value).toBe('');
  expect(cleared.attrs.path).toBe('/');
  expect(cleared.attrs.httponly).toBe(true);
  expect(cleared.attrs.samesite).toBe('Strict');
}

describe.skipIf(!TEST_URL)('session validation', () => {
  let env;
  let app;
  let clock;
  let users;

  beforeAll(async () => {
    env = await setupSeededDatabase();
    clock = movableClock(new Date());
    ({ app } = await buildApp({ prisma: env.prisma, now: clock.now }));
    const { rows } = await env.db.pool.query('SELECT id, email, role, token_version FROM app_user');
    users = Object.fromEntries(rows.map((u) => [u.email, u]));
  });

  afterAll(async () => {
    await env?.close();
  });

  const nowS = () => Math.floor(clock.now().getTime() / 1000);
  /** Valid claims for a seeded user, signed raw; override anything. */
  const claimsFor = (email, overrides = {}) => {
    const u = users[email];
    return {
      sub: u.id,
      role: u.role,
      tv: u.token_version,
      jti: randomUUID(),
      iat: nowS(),
      exp: nowS() + EIGHT_HOURS,
      ...overrides,
    };
  };
  const meWith = (token) => getWithCookie(app, ME, `rt_session=${token}`);

  describe('/auth/me', () => {
    it('returns the user for a valid session, not cacheable', async () => {
      const c = await signedIn(app, EMAILS.admin);
      const res = await c.me();
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ email: EMAILS.admin, role: 'ADMIN' });
      expect(Object.keys(res.body.user).sort()).toEqual([
        'companyId',
        'email',
        'id',
        'name',
        'packageIds',
        'role',
      ]);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(cookieNamed(res, 'rt_session')).toBeUndefined();
    });

    it('401 without a cookie, not cacheable, and no Set-Cookie', async () => {
      const res = await request(app).get(ME);
      expect(res.status).toBe(401);
      expect(res.body).toEqual(UNAUTHENTICATED);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('401 for a garbage cookie, which is cleared', async () => {
      expectSignedOutAndCleared(await meWith('garbage'));
    });

    it('401 for an empty cookie value', async () => {
      expectSignedOutAndCleared(await meWith(''));
    });

    it('a raw token with exactly the right claims is accepted (control for the cases below)', async () => {
      const res = await meWith(signRaw(claimsFor(EMAILS.pm)));
      expect(res.status).toBe(200);
      expect(res.body.user.email).toBe(EMAILS.pm);
    });
  });

  describe('expiry', () => {
    it('a session expires after 8 hours (injected clock)', async () => {
      const start = new Date();
      clock.set(start);
      try {
        const c = await signedIn(app, EMAILS.eng1);
        clock.advanceSeconds(EIGHT_HOURS - 1);
        expect((await c.me()).status).toBe(200);
        clock.advanceSeconds(1);
        expectSignedOutAndCleared(await getWithCookie(app, ME, c.cookieHeader()));
      } finally {
        clock.set(new Date());
      }
    });

    it('a token signed with the real secret and old timestamps is refused', async () => {
      const old = nowS() - 9 * 3600;
      const token = signRaw(claimsFor(EMAILS.pm, { iat: old, exp: old + EIGHT_HOURS }));
      expectSignedOutAndCleared(await meWith(token));
    });

    it('a token whose exp was pushed out (lifetime > 8 h) is refused', async () => {
      const token = signRaw(claimsFor(EMAILS.pm, { exp: nowS() + EIGHT_HOURS + 60 }));
      expectSignedOutAndCleared(await meWith(token));
    });

    it('a token issued more than 8 h ago is refused even with a future exp', async () => {
      const iat = nowS() - EIGHT_HOURS - 60;
      const token = signRaw(claimsFor(EMAILS.pm, { iat, exp: nowS() + 600 }));
      expectSignedOutAndCleared(await meWith(token));
    });
  });

  describe('signature and algorithm', () => {
    it('a token signed with another secret is refused', async () => {
      const token = signRaw(claimsFor(EMAILS.admin), {
        secret: 'not-the-server-secret-0123456789abcdefghij',
      });
      expectSignedOutAndCleared(await meWith(token));
    });

    it('a real session token with an edited payload (role → ADMIN) is refused', async () => {
      const c = await signedIn(app, EMAILS.conAlpha);
      const [header, payload, signature] = c.session.split('.');
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
      const forged = Buffer.from(JSON.stringify({ ...claims, role: 'ADMIN' })).toString(
        'base64url',
      );
      expectSignedOutAndCleared(await meWith(`${header}.${forged}.${signature}`));
      // the genuine token still works
      expect((await c.me()).status).toBe(200);
    });

    it('a real session token with an edited signature is refused', async () => {
      const c = await signedIn(app, EMAILS.conAlpha);
      const [header, payload, signature] = c.session.split('.');
      const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
      expectSignedOutAndCleared(await meWith(`${header}.${payload}.${flipped}`));
    });

    it('an unsigned alg:none token is refused', async () => {
      const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
      const token = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claimsFor(EMAILS.admin))}.`;
      expectSignedOutAndCleared(await meWith(token));
    });

    it('an HS512 token with the right secret is refused', async () => {
      const token = signRaw(claimsFor(EMAILS.admin), { algorithm: 'HS512' });
      expectSignedOutAndCleared(await meWith(token));
    });
  });

  describe('claims', () => {
    it.each([
      ['an extra claim', { admin: true }],
      ['a companyId claim', { companyId: 999 }],
      ['a non-uuid sub', { sub: 'admin@roadtrack.local' }],
      ['an unknown role', { role: 'ROOT' }],
      ['a string tv', { tv: '0' }],
      ['a non-uuid jti', { jti: 'session-1' }],
    ])('%s is refused', async (_label, override) => {
      expectSignedOutAndCleared(await meWith(signRaw(claimsFor(EMAILS.pm, override))));
    });

    it('a token without jti is refused', async () => {
      const { jti: _jti, ...claims } = claimsFor(EMAILS.pm);
      expectSignedOutAndCleared(await meWith(signRaw(claims)));
    });

    it('a token without tv is refused', async () => {
      const { tv: _tv, ...claims } = claimsFor(EMAILS.pm);
      expectSignedOutAndCleared(await meWith(signRaw(claims)));
    });

    it('a well-formed token for a user id that does not exist is refused', async () => {
      const token = signRaw(claimsFor(EMAILS.pm, { sub: randomUUID() }));
      expectSignedOutAndCleared(await meWith(token));
    });

    it('a token claiming a higher role than the user has is refused', async () => {
      const token = signRaw(claimsFor(EMAILS.conAlpha, { role: 'ADMIN' }));
      expectSignedOutAndCleared(await meWith(token));
    });
  });

  describe('user row re-check', () => {
    it('token_version bumped in the database → the session ends', async () => {
      const c = await signedIn(app, EMAILS.eng2);
      expect((await c.me()).status).toBe(200);
      await env.db.pool.query(
        'UPDATE app_user SET token_version = token_version + 1 WHERE email = $1',
        [EMAILS.eng2],
      );
      expectSignedOutAndCleared(await getWithCookie(app, ME, c.cookieHeader()));
      // signing in again works with the new version
      const again = await signedIn(app, EMAILS.eng2);
      expect((await again.me()).status).toBe(200);
    });

    it('a token carrying a newer token_version than the database is refused', async () => {
      const u = users[EMAILS.pm];
      const token = signRaw(claimsFor(EMAILS.pm, { tv: u.token_version + 5 }));
      expectSignedOutAndCleared(await meWith(token));
    });

    it('role changed in the database → the session is rejected', async () => {
      // (An assigned engineer's role cannot change at all: DB3. The admin's can.)
      const c = await signedIn(app, EMAILS.admin);
      expect((await c.me()).body.user.role).toBe('ADMIN');
      await env.db.pool.query("UPDATE app_user SET role = 'PROJECT_MANAGER' WHERE email = $1", [
        EMAILS.admin,
      ]);
      try {
        expectSignedOutAndCleared(await getWithCookie(app, ME, c.cookieHeader()));
        const pkgs = await getWithCookie(app, `${API}/packages`, c.cookieHeader());
        expect(pkgs.status).toBe(401);
        // a new login picks up the new role
        const fresh = await signedIn(app, EMAILS.admin);
        expect((await fresh.me()).body.user.role).toBe('PROJECT_MANAGER');
      } finally {
        await env.db.pool.query("UPDATE app_user SET role = 'ADMIN' WHERE email = $1", [
          EMAILS.admin,
        ]);
      }
    });

    it('user deactivated → the existing session is rejected and login is refused', async () => {
      const c = await signedIn(app, EMAILS.conBeta);
      expect((await c.me()).status).toBe(200);
      await env.db.pool.query('UPDATE app_user SET is_active = false WHERE email = $1', [
        EMAILS.conBeta,
      ]);
      try {
        expectSignedOutAndCleared(await getWithCookie(app, ME, c.cookieHeader()));
        const relogin = await new Client(app).login(EMAILS.conBeta);
        expect(relogin.status).toBe(401);
        expect(relogin.body.error.code).toBe('INVALID_CREDENTIALS');
      } finally {
        await env.db.pool.query('UPDATE app_user SET is_active = true WHERE email = $1', [
          EMAILS.conBeta,
        ]);
      }
      // reactivated: the old token is valid again (token_version unchanged)
      expect((await getWithCookie(app, ME, c.cookieHeader())).status).toBe(200);
    });

    it('scope comes from the database on every request (assignment removed → package gone)', async () => {
      const c = await signedIn(app, EMAILS.eng1);
      const before = await c.get(`${API}/packages`);
      expect(before.body.packages.map((p) => p.code)).toEqual(['PKG-1', 'PKG-2']);
      const { rows } = await env.db.pool.query(
        `DELETE FROM package_engineer pe USING package p, app_user u
          WHERE pe.package_id = p.id AND pe.user_id = u.id AND p.code = 'PKG-2' AND u.email = $1
          RETURNING pe.*`,
        [EMAILS.eng1],
      );
      try {
        const after = await c.get(`${API}/packages`);
        expect(after.body.packages.map((p) => p.code)).toEqual(['PKG-1']);
        expect((await c.me()).body.user.packageIds).toHaveLength(1);
      } finally {
        await env.db.pool.query(
          'INSERT INTO package_engineer (package_id, user_id, created_at) VALUES ($1, $2, $3)',
          [rows[0].package_id, rows[0].user_id, rows[0].created_at],
        );
      }
    });
  });

  describe('cookie handling', () => {
    it('only the configured cookie name is read (a __Host- cookie is ignored in development)', async () => {
      const c = await signedIn(app, EMAILS.pm);
      const res = await getWithCookie(app, ME, `__Host-rt_session=${c.session}`);
      expect(res.status).toBe(401);
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('when the session cookie is repeated, the first one is used', async () => {
      const c = await signedIn(app, EMAILS.pm);
      const good = await getWithCookie(app, ME, `rt_session=${c.session}; rt_session=junk`);
      expect(good.status).toBe(200);
      const bad = await getWithCookie(app, ME, `rt_session=junk; rt_session=${c.session}`);
      expect(bad.status).toBe(401);
    });
  });
});

describe.skipIf(!TEST_URL)('database down during the session lookup', () => {
  let unreachable;
  let app;
  const logged = [];

  beforeAll(async () => {
    const { createPrisma } = await import('../../../src/db/client.js');
    unreachable = createPrisma({
      connectionString: 'postgresql://nobody:s3cret-db-pass@127.0.0.1:1/none',
      max: 1,
    });
    const logger = pino({ level: 'error' }, { write: (line) => logged.push(line) });
    ({ app } = await buildApp({ prisma: unreachable, logger }));
  });

  afterAll(async () => {
    await unreachable?.$disconnect();
  });

  const token = () => {
    const now = Math.floor(Date.now() / 1000);
    return jwt.sign(
      {
        sub: randomUUID(),
        role: 'ADMIN',
        tv: 0,
        jti: randomUUID(),
        iat: now,
        exp: now + EIGHT_HOURS,
      },
      SECRET,
      { algorithm: 'HS256' },
    );
  };

  it('a request with a valid-looking session gets 500 INTERNAL without details', async () => {
    const res = await getWithCookie(app, ME, `rt_session=${token()}`);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'INTERNAL', message: 'An unexpected error occurred.' },
    });
    expect(res.text).not.toMatch(/ECONNREFUSED|127\.0\.0\.1|s3cret|prisma|nobody/i);
    expect(res.headers['x-request-id']).toBeDefined();
    // logged server-side with the request id
    expect(logged.some((line) => line.includes(res.headers['x-request-id']))).toBe(true);
  });

  it('a public route without a session cookie does not touch the database', async () => {
    const res = await request(app).get(`${API}/auth/csrf`);
    expect(res.status).toBe(200);
    expect(res.body.csrfToken).toBeDefined();
  });

  it('a request with an invalid token does not touch the database (signed out, 401)', async () => {
    const res = await getWithCookie(app, ME, 'rt_session=garbage');
    expect(res.status).toBe(401);
  });
});
