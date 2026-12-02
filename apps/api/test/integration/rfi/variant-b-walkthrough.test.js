// Variant B end to end through the real API (M6b): the ARCHITECTURE §11
// worked cascade T1-T14 on PKG-2 10+000-10+500 (PKG-2 has no seeded
// progress, so the km figures are exactly the documented table), plus T15
// (the DBM rework approved: full recovery) and the §12 as-of table.
// Every step is an HTTP call by the right role; nothing is written by hand.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { advance, ch, expectError, rfiIn, setupRfiEnv } from './support.js';

describe.skipIf(!TEST_URL)('Variant B walkthrough through the API (§11 T1-T15, §12)', () => {
  let env;
  const at = {}; // clock after each step, for the as-of checks
  const ids = {};

  beforeAll(async () => {
    env = await setupRfiEnv();
  });

  afterAll(async () => {
    await env?.close();
  });

  const P = 'PKG-2';
  const range = (start, end) => ({ start, end, from: ch(start), to: ch(end) });
  const get = async (id) => (await env.api.get('eng1', id)).body.rfi;

  async function km(asOf) {
    const q = asOf ? `?asOf=${encodeURIComponent(asOf.toISOString())}` : '';
    const res = await env.as.pm.get(`/api/v1/packages/${env.pkg[P]}/progress${q}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const byLayer = Object.fromEntries(res.body.layers.map((l) => [l.layer, l.certifiedKm]));
    return [byLayer.GSB, byLayer.WMM, byLayer.DBM, byLayer.BC];
  }

  async function flagsOf(rfiId, open = true) {
    const res = await env.as.eng1.get(`/api/v1/risk-flags?rfiId=${rfiId}&open=${open}`);
    expect(res.status).toBe(200);
    return res.body.flags;
  }
  const spans = (flags) => flags.map((f) => [f.range.start, f.range.end]);

  async function revoke(rfiId, from, to) {
    const rfi = await get(rfiId);
    return env.api.act('eng1', rfiId, 'revoke', {
      expectedVersion: rfi.version,
      from: ch(from),
      to: ch(to),
      reason: 'Lab test failed',
      labTestRef: 'LAB-GSB-07',
    });
  }

  async function revokeFlag(flag, reason) {
    const rfi = await get(flag.rfi.id);
    return env.as.eng1.post(`/api/v1/risk-flags/${flag.id}/revoke`, {
      expectedVersion: rfi.version,
      reason,
    });
  }

  const clear = (flag, note) => env.as.eng3.post(`/api/v1/risk-flags/${flag.id}/clear`, { note });

  const reworkOf = (rfi, start) =>
    rfi.revisions.find((r) => r.origin === 'REVOCATION_REWORK' && r.range.start === start);

  it('T1-T4: GSB .500, WMM .500, DBM .400, BC 0 (B1 submitted)', async () => {
    const r = range(10000, 10500);
    await rfiIn(env, 'APPROVED', { pkg: P, layer: 'EMBANKMENT', range: r });
    await rfiIn(env, 'APPROVED', { pkg: P, layer: 'SUBGRADE', range: r });
    ids.G1 = (await rfiIn(env, 'APPROVED', { pkg: P, layer: 'GSB', range: r })).id;
    ids.W1 = (await rfiIn(env, 'APPROVED', { pkg: P, layer: 'WMM', range: r })).id;
    ids.D1 = (
      await rfiIn(env, 'APPROVED', { pkg: P, layer: 'DBM', range: range(10000, 10400) })
    ).id;
    ids.B1 = (
      await rfiIn(env, 'SUBMITTED', { pkg: P, layer: 'BC', range: range(10000, 10400) })
    ).id;
    at.T4 = env.clock.last;
    expect(await km()).toEqual([0.5, 0.5, 0.4, 0]);
  });

  it('T5: revoke G1 10+100-10+300 -> flags F1 (W1), F2 (D1), F3 (B1); .300 .300 .200', async () => {
    const res = await revoke(ids.G1, 10100, 10300);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.flagsRaised).toBe(3);
    at.T5 = env.clock.last;
    for (const x of ['W1', 'D1', 'B1']) {
      expect(spans(await flagsOf(ids[x]))).toEqual([[10100, 10300]]);
    }
    expect(await km()).toEqual([0.3, 0.3, 0.2, 0]);
  });

  it('T6: 10+250-10+450 refused (already revoked 10+250-10+300); 10+300-10+450 -> F4, F5, F6', async () => {
    const refused = await revoke(ids.G1, 10250, 10450);
    expect(expectError(refused, 422, 'ALREADY_REVOKED').message).toBe(
      'GSB already revoked on 10+250 to 10+300',
    );
    const res = await revoke(ids.G1, 10300, 10450);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(spans(await flagsOf(ids.W1))).toEqual([
      [10100, 10300],
      [10300, 10450],
    ]);
    expect(spans(await flagsOf(ids.D1))).toEqual([
      [10100, 10300],
      [10300, 10400],
    ]);
    expect(await km()).toEqual([0.15, 0.15, 0.1, 0]);
  });

  it('T7: F1 resolved by REVOKE -> V3 on W1; F7 (D1), F8 (B1); DBM stays .100 (union)', async () => {
    const [f1] = await flagsOf(ids.W1);
    const res = await revokeFlag(f1, 'WMM over revoked GSB removed');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ pieces: 1, flagsRaised: 2, flag: { resolution: 'REVOKED' } });
    expect((await get(ids.W1)).status).toBe('PARTLY_APPROVED');
    expect(spans(await flagsOf(ids.D1))).toEqual([
      [10100, 10300],
      [10100, 10300],
      [10300, 10400],
    ]);
    expect(await km()).toEqual([0.15, 0.15, 0.1, 0]);
  });

  it('T8: B1 rejected -> F3, F6, F8 superseded', async () => {
    const b1 = await advance(env, await get(ids.B1), 'REJECTED');
    expect(b1.status).toBe('REJECTED');
    expect(await flagsOf(ids.B1)).toEqual([]);
    const closed = await flagsOf(ids.B1, false);
    expect(closed.map((f) => f.resolution)).toEqual(['SUPERSEDED', 'SUPERSEDED', 'SUPERSEDED']);
    expect(await km()).toEqual([0.15, 0.15, 0.1, 0]);
  });

  it('T9: F2 resolved by REVOKE -> V4 on D1; F7 superseded', async () => {
    const [f2] = (await flagsOf(ids.D1)).filter((f) => f.range.start === 10100);
    const res = await revokeFlag(f2, 'DBM over revoked GSB removed');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(spans(await flagsOf(ids.D1))).toEqual([[10300, 10400]]); // only F5 left
    expect(await km()).toEqual([0.15, 0.15, 0.1, 0]);
  });

  it('T10: G1 rework R1 approved 10+100-10+300 (re-approval) -> GSB .350', async () => {
    const r1 = reworkOf(await get(ids.G1), 10100);
    expect(r1).toMatchObject({ status: 'DRAFT', range: { start: 10100, end: 10300 } });
    const done = await advance(env, r1, 'APPROVED');
    expect(done.status).toBe('APPROVED');
    expect(await km()).toEqual([0.35, 0.15, 0.1, 0]);
  });

  it('T11: W1 rework approved -> WMM .350; clearing F5 and F4 refused (CLEAR_GUARD)', async () => {
    const w1r = reworkOf(await get(ids.W1), 10100);
    await advance(env, w1r, 'APPROVED');
    expect(await km()).toEqual([0.35, 0.35, 0.1, 0]);

    const [f5] = await flagsOf(ids.D1);
    const refusedF5 = await clear(f5, 'Re-inspected');
    expect(expectError(refusedF5, 422, 'CLEAR_GUARD').message).toBe(
      'Cannot clear: WMM approval at risk on 10+300 to 10+400',
    );
    const [f4] = (await flagsOf(ids.W1)).filter((f) => f.range.start === 10300);
    const refusedF4 = await clear(f4, 'Re-inspected');
    expect(expectError(refusedF4, 422, 'CLEAR_GUARD').message).toBe(
      'Cannot clear: GSB not approved on 10+300 to 10+450',
    );
  });

  it('T12: G1 rework R2 approved 10+300-10+450 -> GSB .500', async () => {
    await advance(env, reworkOf(await get(ids.G1), 10300), 'APPROVED');
    at.T12 = env.clock.last;
    expect(await km()).toEqual([0.5, 0.35, 0.1, 0]);
  });

  it('T13: F4 cleared (GSB certified) -> WMM .500; a note is required; clearing twice is refused', async () => {
    const [f4] = (await flagsOf(ids.W1)).filter((f) => f.range.start === 10300);
    expectError(await clear(f4, '   '), 400, 'VALIDATION');
    expectError(
      await env.as.conBeta.post(`/api/v1/risk-flags/${f4.id}/clear`, { note: 'x' }),
      403,
      'FORBIDDEN_ROLE',
    );
    expectError(
      await env.as.eng2.post(`/api/v1/risk-flags/${f4.id}/clear`, { note: 'x' }),
      404,
      'NOT_FOUND',
    );
    const res = await clear(f4, 'GSB rework approved; WMM retested');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.flag).toMatchObject({
      open: false,
      resolution: 'CLEARED',
      resolutionNote: 'GSB rework approved; WMM retested',
    });
    at.T13 = env.clock.last;
    expect(await km()).toEqual([0.5, 0.5, 0.1, 0]);
    expectError(await clear(f4, 'again'), 409, 'INVALID_TRANSITION');
  });

  it('T14: F5 cleared (WMM certified) -> DBM .200; no open flags remain', async () => {
    const [f5] = await flagsOf(ids.D1);
    const res = await clear(f5, 'WMM certified; DBM retested');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await km()).toEqual([0.5, 0.5, 0.2, 0]);
    const open = await env.as.eng1.get(`/api/v1/risk-flags?packageId=${env.pkg[P]}&open=true`);
    expect(open.body.flags).toEqual([]);
  });

  it('T15 (recovery): the DBM rework approved -> back to the starting .500 .500 .400', async () => {
    const d1r = reworkOf(await get(ids.D1), 10100);
    expect(d1r).toMatchObject({ status: 'DRAFT', range: { start: 10100, end: 10300 } });
    await advance(env, d1r, 'APPROVED');
    expect(await km()).toEqual([0.5, 0.5, 0.4, 0]);
    const { rows } = await env.pool.query('SELECT * FROM rt_package_invariant_breaches($1)', [
      env.pkg[P],
    ]);
    expect(rows).toEqual([]);
  });

  it('§12: history is reproducible as of any past moment', async () => {
    expect(await km(at.T4)).toEqual([0.5, 0.5, 0.4, 0]);
    expect(await km(at.T5)).toEqual([0.3, 0.3, 0.2, 0]);
    expect(await km(at.T12)).toEqual([0.5, 0.35, 0.1, 0]);
    expect(await km(at.T13)).toEqual([0.5, 0.5, 0.1, 0]);
  });
});
