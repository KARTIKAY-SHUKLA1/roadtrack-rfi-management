// M7 reports (brief core requirements 4-6, C10; ARCHITECTURE §10, §12;
// DEC-35): strip view (incl. past dates), click-to-list, plans, planned vs
// actual with days behind, stuck stretches and long waits, development clock.
// PKG-2 0+000-1+000 is used: it has no seeded facts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import { TEST_URL } from '../support/db.js';
import { daysBehind, plannedCumulativeAt } from '../../../src/domain/planning.js';
import { signedIn, EMAILS } from '../auth/support.js';
import { advance, ch, expectError, rfiIn, setupRfiEnv } from './support.js';

describe.skipIf(!TEST_URL)('M7 reports', () => {
  let env;
  const P = 'PKG-2';
  const ids = {};
  const at = {};
  const range = (start, end) => ({ start, end, from: ch(start), to: ch(end) });
  const DAY = 86_400_000;
  const q = (date) => `asOf=${encodeURIComponent(date.toISOString())}`;
  const pkgUrl = (path) => `/api/v1/packages/${env.pkg[P]}${path}`;

  beforeAll(async () => {
    env = await setupRfiEnv();
    at.start = env.clock();
    ids.E = (
      await rfiIn(env, 'APPROVED', { pkg: P, layer: 'EMBANKMENT', range: range(0, 1000) })
    ).id;
    at.approved = env.clock.last;
    ids.S1 = (
      await rfiIn(env, 'SUBMITTED', { pkg: P, layer: 'SUBGRADE', range: range(0, 500) })
    ).id;
    at.submitted = env.clock.last;
    ids.S2 = (
      await rfiIn(env, 'REJECTED', { pkg: P, layer: 'SUBGRADE', range: range(500, 700) })
    ).id;
    const e = (await env.api.get('eng1', ids.E)).body.rfi;
    const res = await env.api.act('eng1', ids.E, 'revoke', {
      expectedVersion: e.version,
      from: ch(800),
      to: ch(1000),
      reason: 'Lab test failed',
      labTestRef: 'LAB-E-9',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    at.end = env.clock.last;
  });

  afterAll(async () => {
    await env?.close();
  });

  const segmentsOf = (strip, layer) =>
    strip.rows.find((r) => r.layer === layer).segments.map((s) => [s.start, s.end, s.status]);

  describe('strip view', () => {
    it('colours every layer over the whole package, gap-free, with the DEC-09 priority', async () => {
      const res = await env.as.pm.get(pkgUrl('/strip'));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const strip = res.body.strip;
      expect(strip.extent).toMatchObject({ start: 0, end: 20000, from: '0+000', to: '20+000' });
      expect(strip.rows.map((r) => r.layer)).toEqual([
        'EMBANKMENT',
        'SUBGRADE',
        'GSB',
        'WMM',
        'DBM',
        'BC',
      ]);
      expect(segmentsOf(strip, 'EMBANKMENT')).toEqual([
        [0, 800, 'APPROVED'],
        [800, 1000, 'REVOKED'],
        [1000, 20000, 'NOT_STARTED'],
      ]);
      expect(segmentsOf(strip, 'SUBGRADE')).toEqual([
        [0, 500, 'UNDER_INSPECTION'],
        [500, 700, 'REJECTED'],
        [700, 20000, 'NOT_STARTED'],
      ]);
      for (const row of strip.rows) {
        expect(row.segments[0].start).toBe(0);
        expect(row.segments.at(-1).end).toBe(20000);
        row.segments.slice(1).forEach((s, i) => expect(s.start).toBe(row.segments[i].end));
      }
    });

    it('replays a past moment from the status history (DEC-07)', async () => {
      const res = await env.as.pm.get(pkgUrl(`/strip?${q(at.approved)}`));
      expect(segmentsOf(res.body.strip, 'EMBANKMENT')).toEqual([
        [0, 1000, 'APPROVED'],
        [1000, 20000, 'NOT_STARTED'],
      ]);
      expect(segmentsOf(res.body.strip, 'SUBGRADE')).toEqual([[0, 20000, 'NOT_STARTED']]);
      const submitted = await env.as.pm.get(pkgUrl(`/strip?${q(at.submitted)}`));
      expect(segmentsOf(submitted.body.strip, 'SUBGRADE')).toEqual([
        [0, 500, 'UNDER_INSPECTION'],
        [500, 20000, 'NOT_STARTED'],
      ]);
    });

    it('replays a moment before an approved RFI existed (its later facts are left out)', async () => {
      const before = new Date(at.start.getTime() - 1000);
      const res = await env.as.pm.get(pkgUrl(`/strip?${q(before)}`));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      for (const row of res.body.strip.rows) {
        expect(row.segments.map((s) => [s.start, s.end, s.status])).toEqual([
          [0, 20000, 'NOT_STARTED'],
        ]);
      }
    });

    it('clicking a stretch lists its RFIs (GET /rfis overlap filter)', async () => {
      const layer = env.layer.SUBGRADE;
      const res = await env.as.pm.get(
        `/api/v1/rfis?packageId=${env.pkg[P]}&layerId=${layer}&from=${encodeURIComponent('0+400')}&to=${encodeURIComponent('0+600')}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.rfis.map((r) => r.id).sort()).toEqual([ids.S1, ids.S2].sort());
    });

    it('is scoped (404) and validates asOf', async () => {
      expectError(await env.as.conAlpha.get(pkgUrl('/strip')), 404, 'NOT_FOUND');
      expectError(await env.as.pm.get(pkgUrl('/strip?asOf=soon')), 400, 'VALIDATION');
    });
  });

  describe('plans and planned vs actual', () => {
    const plan = (entries) => env.as.pm.post(pkgUrl('/plans'), { entries });

    it('the project manager uploads versions; the previous one is kept inactive', async () => {
      const first = await plan([{ layer: 'EMBANKMENT', month: '2026-11', plannedKm: 1 }]);
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      expect(first.body.active).toMatchObject({ version: 1, isActive: true });
      const second = await plan([
        { layer: 'EMBANKMENT', month: '2026-11', plannedKm: 1 },
        { layer: 'EMBANKMENT', month: '2026-12', plannedKm: 1.5 },
        { layer: 'SUBGRADE', month: '2026-12', plannedKm: 0.75 },
      ]);
      expect(second.status).toBe(201);
      expect(second.body.active.version).toBe(2);
      expect(second.body.active.entries).toEqual([
        { layer: 'EMBANKMENT', month: '2026-11', plannedKm: 1 },
        { layer: 'EMBANKMENT', month: '2026-12', plannedKm: 1.5 },
        { layer: 'SUBGRADE', month: '2026-12', plannedKm: 0.75 },
      ]);
      expect(second.body.versions.map((v) => [v.version, v.isActive])).toEqual([
        [2, true],
        [1, false],
      ]);
    });

    it('refuses other roles and invalid plans', async () => {
      const entries = [{ layer: 'EMBANKMENT', month: '2026-11', plannedKm: 1 }];
      expectError(await env.as.eng1.post(pkgUrl('/plans'), { entries }), 403, 'FORBIDDEN_ROLE');
      expectError(await env.as.conBeta.post(pkgUrl('/plans'), { entries }), 403, 'FORBIDDEN_ROLE');
      for (const bad of [
        [{ layer: 'NOPE', month: '2026-11', plannedKm: 1 }],
        [{ layer: 'EMBANKMENT', month: '2026-13', plannedKm: 1 }],
        [{ layer: 'EMBANKMENT', month: '2026-11', plannedKm: 1.0005 }],
        [{ layer: 'EMBANKMENT', month: '2026-11', plannedKm: -1 }],
        [entries[0], entries[0]],
        [],
      ]) {
        expectError(await plan(bad), 400, 'VALIDATION');
      }
      expect((await env.as.pm.get(pkgUrl('/plans'))).body.active.version).toBe(2);
    });

    it('reports planned and actual cumulative km and days behind per layer', async () => {
      const asOf = new Date(at.end.getTime() + 14 * DAY);
      const res = await env.as.pm.get(pkgUrl(`/planned-vs-actual?${q(asOf)}`));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const emb = res.body.layers.find((l) => l.layer === 'EMBANKMENT');
      const entries = [
        { month: '2026-11', plannedM: 1000 },
        { month: '2026-12', plannedM: 1500 },
      ];
      // actual = certified: 1 km approved minus 0.2 km revoked
      expect(emb.actualKm).toBe(0.8);
      expect(emb.plannedKmToDate).toBeCloseTo(
        plannedCumulativeAt(entries, asOf.getTime()) / 1000,
        3,
      );
      expect(emb.daysBehind).toBe(daysBehind(entries, 800, asOf.getTime()));
      expect(emb.months.map((m) => [m.month, m.plannedKm, m.plannedCumulativeKm])).toEqual([
        ['2026-11', 1, 1],
        ['2026-12', 1.5, 2.5],
      ]);
      const gsb = res.body.layers.find((l) => l.layer === 'GSB');
      expect(gsb).toMatchObject({ months: [], plannedKmToDate: null, daysBehind: null });
      expect(res.body.plan.version).toBe(2);
    });
  });

  describe('stuck stretches and long waits', () => {
    it('after 31 days: certified EMBANKMENT where SUBGRADE has not started, and S1 waiting', async () => {
      const asOf = new Date(at.end.getTime() + 31 * DAY);
      const res = await env.as.pm.get(pkgUrl(`/stuck?${q(asOf)}`));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      // [0,500) started (S1 open), [500,700) only a rejected RFI, [800,1000) revoked
      expect(res.body.stuckStretches.map((s) => [s.layer, s.nextLayer, s.from, s.to])).toEqual([
        ['EMBANKMENT', 'SUBGRADE', '0+500', '0+800'],
      ]);
      expect(res.body.stuckStretches[0].daysSinceApproval).toBeGreaterThanOrEqual(31);
      expect(res.body.waitingForInspection.map((w) => [w.rfiId, w.status])).toEqual([
        [ids.S1, 'SUBMITTED'],
      ]);
      expect(res.body.waitingForInspection[0].hoursWaiting).toBeGreaterThan(48);
    });

    it('today nothing is stuck yet (approved < 30 days, submitted < 48 h ago)', async () => {
      const res = await env.as.pm.get(pkgUrl('/stuck'));
      expect(res.body.stuckStretches).toEqual([]);
      expect(res.body.waitingForInspection).toEqual([]);
    });
  });

  describe('development clock (C10)', () => {
    async function appWith(devClock) {
      const { createApp } = await import('../../../src/app.js');
      return createApp({
        db: { ping: async () => {} },
        prisma: env.prisma,
        auth: env.auth,
        logger: pino({ level: 'silent' }),
        clock: devClock?.now,
        devClock,
      });
    }

    it('admin moves it forward; commands use it; it never goes back; other roles 403', async () => {
      const { createDevClock } = await import('../../../src/lib/devClock.js');
      const devClock = createDevClock();
      const app = await appWith(devClock);
      const admin = await signedIn(app, EMAILS.admin);
      const pm = await signedIn(app, EMAILS.pm);
      const target = new Date(env.clock().getTime() + 40 * DAY);
      const res = await admin.post('/api/v1/admin/clock', { now: target.toISOString() });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(Date.parse(res.body.now)).toBeGreaterThanOrEqual(target.getTime());
      expectError(
        await admin.post('/api/v1/admin/clock', { now: at.start.toISOString() }),
        409,
        'INVALID_TRANSITION',
      );
      expectError(await pm.post('/api/v1/admin/clock', { advanceHours: 1 }), 403, 'FORBIDDEN_ROLE');
      expectError(await admin.post('/api/v1/admin/clock', {}), 400, 'VALIDATION');
      // reports default to the development clock: 40 days later EMBANKMENT is stuck
      const stuck = await pm.get(pkgUrl('/stuck'));
      expect(stuck.body.stuckStretches.length).toBe(1);
      expect(Date.parse(stuck.body.asOf)).toBeGreaterThanOrEqual(target.getTime());
    });

    it('is not mounted without a development clock (production)', async () => {
      const app = await appWith(undefined);
      const admin = await signedIn(app, EMAILS.admin);
      expectError(await admin.get('/api/v1/admin/clock'), 404, 'NOT_FOUND');
    });
  });

  it('S1 inspected later no longer waits', async () => {
    const s1 = (await env.api.get('eng1', ids.S1)).body.rfi;
    await advance(env, s1, 'INSPECTED');
    const asOf = new Date(env.clock().getTime() + 31 * DAY);
    const res = await env.as.pm.get(pkgUrl(`/stuck?${q(asOf)}`));
    expect(res.body.waitingForInspection).toEqual([]);
  });
});
