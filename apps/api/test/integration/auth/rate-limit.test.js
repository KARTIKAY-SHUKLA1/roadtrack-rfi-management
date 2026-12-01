// Login rate limiting on the real app (DEC-28): failed logins per IP and per
// e-mail; a blocked caller gets 429 RATE_LIMITED with Retry-After, even with
// the correct password. Client IPs are set with X-Forwarded-For, which the
// app trusts from loopback (the nginx proxy in deployment, supertest here).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { createLoginLimiter } from '../../../src/auth/rateLimit.js';
import {
  API,
  Client,
  EMAILS,
  PASSWORD,
  buildApp,
  cookieNamed,
  setupSeededDatabase,
} from './support.js';

const RATE_LIMITED = {
  error: {
    code: 'RATE_LIMITED',
    message: 'Too many failed sign-in attempts. Please wait and try again.',
  },
};

describe.skipIf(!TEST_URL)('login rate limiting', () => {
  let env;

  beforeAll(async () => {
    env = await setupSeededDatabase();
  });

  afterAll(async () => {
    await env?.close();
  });

  const from = (app, ip) => new Client(app, { ip });

  describe('default limits (5 failures per e-mail)', () => {
    let app;
    beforeAll(async () => {
      ({ app } = await buildApp({ prisma: env.prisma }));
    });

    it('blocks the e-mail after 5 failures; the correct password is then refused with 429', async () => {
      for (let i = 1; i <= 5; i += 1) {
        const res = await from(app, '10.1.0.1').login(EMAILS.pm, `wrong-${i}`);
        expect(res.status, `attempt ${i}`).toBe(401);
      }
      const blocked = await from(app, '10.1.0.1').login(EMAILS.pm, PASSWORD);
      expect(blocked.status).toBe(429);
      expect(blocked.body).toEqual(RATE_LIMITED);
      const retryAfter = Number(blocked.headers['retry-after']);
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThan(800);
      expect(retryAfter).toBeLessThanOrEqual(900);
      expect(cookieNamed(blocked, 'rt_session')).toBeUndefined();
      expect(blocked.headers['cache-control']).toBe('no-store');
    });

    it('the e-mail stays blocked from another IP, also when written differently', async () => {
      const other = await from(app, '10.1.0.2').login(EMAILS.pm, PASSWORD);
      expect(other.status).toBe(429);
      const variant = await from(app, '10.1.0.3').login('  PM@RoadTrack.Local', PASSWORD);
      expect(variant.status).toBe(429);
    });

    it('other e-mails from the same IP still work (5 < 20 per IP)', async () => {
      const res = await from(app, '10.1.0.1').login(EMAILS.admin, PASSWORD);
      expect(res.status).toBe(200);
    });

    it('a blocked login writes no audit row', async () => {
      const count = async () =>
        (
          await env.db.pool.query(
            "SELECT count(*)::int AS n FROM audit_log a JOIN app_user u ON u.id = a.actor_id WHERE a.action = 'auth.login' AND u.email = $1",
            [EMAILS.pm],
          )
        ).rows[0].n;
      const before = await count();
      expect((await from(app, '10.1.0.4').login(EMAILS.pm, PASSWORD)).status).toBe(429);
      expect(await count()).toBe(before);
    });

    it('invalid input (400) is not counted as a failure', async () => {
      for (let i = 0; i < 6; i += 1) {
        const c = from(app, '10.1.0.5');
        await c.fetchCsrf();
        const res = await c.post(`${API}/auth/login`, { email: EMAILS.eng1 });
        expect(res.status).toBe(400);
      }
      expect((await from(app, '10.1.0.5').login(EMAILS.eng1)).status).toBe(200);
    });
  });

  describe('injected limiter and clock', () => {
    let app;
    let t;
    beforeAll(async () => {
      t = Date.UTC(2026, 10, 20, 9, 0, 0);
      const loginLimiter = createLoginLimiter({ now: () => t, maxPerIp: 3, maxPerEmail: 3 });
      ({ app } = await buildApp({ prisma: env.prisma, loginLimiter }));
    });

    it('blocks an IP after maxPerIp failures across different e-mails (unknown ones included)', async () => {
      expect((await from(app, '10.2.0.1').login(EMAILS.eng1, 'x')).status).toBe(401);
      expect((await from(app, '10.2.0.1').login('ghost@roadtrack.local', 'x')).status).toBe(401);
      expect((await from(app, '10.2.0.1').login(EMAILS.eng2, 'x')).status).toBe(401);

      const blocked = await from(app, '10.2.0.1').login(EMAILS.eng3, PASSWORD);
      expect(blocked.status).toBe(429);
      expect(blocked.headers['retry-after']).toBe('900');
      // another IP is not affected
      expect((await from(app, '10.2.0.2').login(EMAILS.eng3, PASSWORD)).status).toBe(200);
    });

    it('Retry-After counts down with the clock and the block ends with the window', async () => {
      t += 100_000;
      const still = await from(app, '10.2.0.1').login(EMAILS.eng3, PASSWORD);
      expect(still.status).toBe(429);
      expect(still.headers['retry-after']).toBe('800');
      t += 800_000;
      expect((await from(app, '10.2.0.1').login(EMAILS.eng3, PASSWORD)).status).toBe(200);
    });

    it('a success clears the e-mail counter but not the IP counter', async () => {
      // e-mail conAlpha: 2 failures from different IPs, then a success
      expect((await from(app, '10.3.0.1').login(EMAILS.conAlpha, 'x')).status).toBe(401);
      expect((await from(app, '10.3.0.2').login(EMAILS.conAlpha, 'x')).status).toBe(401);
      expect((await from(app, '10.3.0.2').login(EMAILS.conAlpha)).status).toBe(200);
      // two more failures: 2 of 3 again, not 4 of 3
      expect((await from(app, '10.3.0.3').login(EMAILS.conAlpha, 'x')).status).toBe(401);
      expect((await from(app, '10.3.0.4').login(EMAILS.conAlpha, 'x')).status).toBe(401);
      expect((await from(app, '10.3.0.5').login(EMAILS.conAlpha)).status).toBe(200);
      // IP 10.3.0.2 keeps its earlier failure despite the success: two more block it
      expect((await from(app, '10.3.0.2').login(EMAILS.conBeta, 'x')).status).toBe(401);
      expect((await from(app, '10.3.0.2').login(EMAILS.conBeta, 'x')).status).toBe(401);
      expect((await from(app, '10.3.0.2').login(EMAILS.admin)).status).toBe(429);
    });
  });
});
