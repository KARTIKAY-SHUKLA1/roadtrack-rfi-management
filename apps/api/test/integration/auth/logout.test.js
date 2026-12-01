// POST /api/v1/auth/logout against a real PostgreSQL (ARCHITECTURE §15):
// token_version is incremented, so EVERY session of the user ends; the
// cookie is cleared; an anonymous CSRF token is returned; the event is audited.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import {
  API,
  Client,
  EMAILS,
  RESPONSE_INTERNALS,
  assertNoSecrets,
  buildApp,
  cookieNamed,
  getWithCookie,
  setupSeededDatabase,
  signedIn,
} from './support.js';

const ME = `${API}/auth/me`;

describe.skipIf(!TEST_URL)('POST /auth/logout', () => {
  let env;
  let app;

  beforeAll(async () => {
    env = await setupSeededDatabase();
    ({ app } = await buildApp({ prisma: env.prisma }));
  });

  afterAll(async () => {
    await env?.close();
  });

  const userRow = async (email) =>
    (await env.db.pool.query('SELECT id, token_version FROM app_user WHERE email = $1', [email]))
      .rows[0];
  const logoutAudits = async (userId) =>
    (
      await env.db.pool.query(
        "SELECT * FROM audit_log WHERE action = 'auth.logout' AND actor_id = $1 ORDER BY id",
        [userId],
      )
    ).rows;

  describe('signed in', () => {
    let a;
    let b;
    let savedA;
    let savedB;
    let res;
    let before;

    beforeAll(async () => {
      before = await userRow(EMAILS.pm);
      a = await signedIn(app, EMAILS.pm);
      b = await signedIn(app, EMAILS.pm); // a second, concurrent session (another browser)
      savedA = a.cookieHeader();
      savedB = b.cookieHeader();
      expect((await a.me()).status).toBe(200);
      expect((await b.me()).status).toBe(200);
      res = await a.logout({ headers: { 'X-Request-Id': 'logout-req-1' } });
    });

    it('returns 200 with a new anonymous CSRF token, not cacheable', () => {
      expect(res.status).toBe(200);
      expect(Object.keys(res.body)).toEqual(['csrfToken']);
      expect(res.body.csrfToken).toMatch(/^v1\./);
      expect(res.headers['cache-control']).toBe('no-store');
      assertNoSecrets(res.text, RESPONSE_INTERNALS);
    });

    it('clears the session cookie and sets the CSRF cookie to the new token', () => {
      const session = cookieNamed(res, 'rt_session');
      expect(session.cleared).toBe(true);
      expect(session.attrs.path).toBe('/');
      expect(session.attrs.httponly).toBe(true);
      expect(session.attrs.samesite).toBe('Strict');
      expect(cookieNamed(res, 'rt_csrf').value).toBe(res.body.csrfToken);
    });

    it('increments token_version once', async () => {
      expect((await userRow(EMAILS.pm)).token_version).toBe(before.token_version + 1);
    });

    it('the old session cookie, replayed, is rejected', async () => {
      const replay = await getWithCookie(app, ME, savedA);
      expect(replay.status).toBe(401);
      expect(replay.body.error.code).toBe('UNAUTHENTICATED');
      expect(cookieNamed(replay, 'rt_session').cleared).toBe(true);
    });

    it('the second concurrent session of the same user is rejected too', async () => {
      const other = await getWithCookie(app, ME, savedB);
      expect(other.status).toBe(401);
      expect(other.body.error.code).toBe('UNAUTHENTICATED');
      const pkgs = await getWithCookie(app, `${API}/packages`, savedB);
      expect(pkgs.status).toBe(401);
    });

    it('sessions of other users are unaffected', async () => {
      const c = await signedIn(app, EMAILS.admin);
      const other = await signedIn(app, EMAILS.eng1);
      await c.logout();
      expect((await other.me()).status).toBe(200);
    });

    it('writes one auth.logout audit row with actor, request id and the version change', async () => {
      const rows = (await logoutAudits(before.id)).filter((r) => r.request_id === 'logout-req-1');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        entity_type: 'user',
        entity_id: before.id,
        action: 'auth.logout',
        actor_id: before.id,
        actor_role: 'PROJECT_MANAGER',
        request_id: 'logout-req-1',
        old_value: { tokenVersion: before.token_version },
        new_value: { tokenVersion: before.token_version + 1 },
      });
      assertNoSecrets(JSON.stringify(rows));
    });

    it('the anonymous token from logout is accepted by the next login', async () => {
      expect(a.session).toBeUndefined();
      const again = await a.login(EMAILS.pm);
      expect(again.status).toBe(200);
      expect((await a.me()).status).toBe(200);
    });

    it('the session-bound CSRF token of the ended session is no longer accepted', async () => {
      const c = await signedIn(app, EMAILS.eng2);
      const oldToken = c.csrfToken;
      await c.logout();
      const res2 = await c.post(
        `${API}/auth/login`,
        { email: EMAILS.eng2, password: 'x' },
        {
          csrf: oldToken,
          headers: { Cookie: `rt_csrf=${oldToken}` },
        },
      );
      expect(res2.status).toBe(403);
      expect(res2.body.error.code).toBe('CSRF_TOKEN_INVALID');
    });
  });

  it('logout without a CSRF token is refused and the session stays valid', async () => {
    const c = await signedIn(app, EMAILS.conAlpha);
    const res = await c.logout({ csrf: null });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_TOKEN_INVALID');
    expect((await c.me()).status).toBe(200);
  });

  it('logout with an anonymous CSRF token while signed in is refused', async () => {
    const c = await signedIn(app, EMAILS.conAlpha);
    const anon = new Client(app);
    await anon.fetchCsrf();
    const res = await c.logout({
      csrf: anon.csrfToken,
      headers: { Cookie: `rt_session=${c.session}; rt_csrf=${anon.csrfToken}` },
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_TOKEN_INVALID');
    expect((await c.me()).status).toBe(200);
  });

  describe('signed out', () => {
    it('is still 200 with an anonymous token, changes nothing and writes no audit row', async () => {
      const count = async () =>
        (
          await env.db.pool.query(
            "SELECT count(*)::int AS n FROM audit_log WHERE action = 'auth.logout'",
          )
        ).rows[0].n;
      const versions = async () =>
        (await env.db.pool.query('SELECT email, token_version FROM app_user ORDER BY email')).rows;
      const [auditBefore, versionsBefore] = [await count(), await versions()];

      const c = new Client(app);
      await c.fetchCsrf();
      const tokenBefore = c.csrfToken;
      const res = await c.logout();
      expect(res.status).toBe(200);
      expect(res.body.csrfToken).toMatch(/^v1\./);
      expect(res.body.csrfToken).not.toBe(tokenBefore);
      expect(cookieNamed(res, 'rt_session').cleared).toBe(true);
      expect(res.headers['cache-control']).toBe('no-store');

      expect(await count()).toBe(auditBefore);
      expect(await versions()).toEqual(versionsBefore);
    });

    it('with a revoked session cookie: needs a fresh (anonymous) CSRF token, then 200', async () => {
      const a = await signedIn(app, EMAILS.eng3);
      const b = await signedIn(app, EMAILS.eng3);
      await b.logout(); // ends a's session too
      // a still holds its session-bound token, which no longer matches any session
      const stale = await a.logout();
      expect(stale.status).toBe(403);
      expect(stale.body.error.code).toBe('CSRF_TOKEN_INVALID');
      // the SPA's recovery path: fetch a token (anonymous: the session is gone), then log out
      const csrf = await a.fetchCsrf();
      expect(csrf.status).toBe(200);
      const res = await a.logout();
      expect(res.status).toBe(200);
      expect(cookieNamed(res, 'rt_session').cleared).toBe(true);
    });
  });

  it('two concurrent logouts of the same session version increment token_version once and audit once', async () => {
    // Service level: over HTTP the second request may arrive after the first
    // commit, when its CSRF token is already bound to a dead session (403).
    const { logout } = await import('../../../src/auth/service.js');
    const before = await userRow(EMAILS.eng1);
    const auditsBefore = (await logoutAudits(before.id)).length;
    const user = { id: before.id, role: 'ENGINEER' };
    const at = new Date();
    await Promise.all([
      logout(env.prisma, { user, tokenVersion: before.token_version, at, requestId: 'race-1' }),
      logout(env.prisma, { user, tokenVersion: before.token_version, at, requestId: 'race-2' }),
    ]);
    expect((await userRow(EMAILS.eng1)).token_version).toBe(before.token_version + 1);
    expect((await logoutAudits(before.id)).length).toBe(auditsBefore + 1);
  });

  it('logging out two sessions of the same user one after the other: both end, one increment', async () => {
    const before = await userRow(EMAILS.conBeta);
    const a = await signedIn(app, EMAILS.conBeta);
    const b = await signedIn(app, EMAILS.conBeta);
    expect((await a.logout()).status).toBe(200);
    // b's session is already over: its logout needs a fresh anonymous token
    await b.fetchCsrf();
    expect((await b.logout()).status).toBe(200);
    expect((await userRow(EMAILS.conBeta)).token_version).toBe(before.token_version + 1);
  });
});
