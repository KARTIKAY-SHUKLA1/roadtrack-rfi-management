// Variant B, M6a (brief: "a lab test fails on an approved stretch, and the
// engineer revokes the approval. Every upper-layer RFI on that stretch is
// flagged 'at risk', and progress drops to match"; ARCHITECTURE §11, BR-50,
// DEC-12, DEC-33). The §11 worked cascade is replayed through the real API
// on a fresh 500 m stretch (offset s), checking flags and km per layer.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { toActor } from '../../../src/auth/service.js';
import { resolveFlagByRevoke } from '../../../src/rfi/revocation.js';
import { advance, auditRows, ch, expectError, rfiIn, setupRfiEnv, snapshot } from './support.js';

describe.skipIf(!TEST_URL)('Variant B: revocation and the at-risk cascade', () => {
  let env;

  beforeAll(async () => {
    env = await setupRfiEnv();
  });

  afterAll(async () => {
    await env?.close();
  });

  const range = (start, end) => ({ start, end, from: ch(start), to: ch(end) });
  const revoke = (who, rfi, from, to, extra = {}) =>
    env.api.act(who, rfi.id, 'revoke', {
      expectedVersion: rfi.version,
      from: ch(from),
      to: ch(to),
      reason: 'Lab test failed: field density 92 %',
      labTestRef: 'LAB-2026-114',
      ...extra,
    });
  const preview = (who, rfi, from, to) =>
    env.as[who].get(
      `/api/v1/rfis/${rfi.id}/revocation-impact?from=${encodeURIComponent(ch(from))}&to=${encodeURIComponent(ch(to))}`,
    );
  const fresh = async (who, rfi) => (await env.api.get(who, rfi.id)).body.rfi;

  async function km(pkg = 'PKG-1') {
    const res = await env.as.pm.get(`/api/v1/packages/${env.pkg[pkg]}/progress`);
    expect(res.status).toBe(200);
    return Object.fromEntries(res.body.layers.map((l) => [l.layer, l.certifiedKm]));
  }

  async function openFlags(rfiId) {
    const { rows } = await env.pool.query(
      'SELECT * FROM risk_flag WHERE rfi_id = $1 AND resolved_at IS NULL ORDER BY start_m',
      [rfiId],
    );
    return rows;
  }

  /** An approved RFI on every layer from EMBANKMENT up to `top` over r. */
  async function approvedStack(r, layers) {
    const out = {};
    for (const layer of layers) out[layer] = await rfiIn(env, 'APPROVED', { layer, range: r });
    return out;
  }

  describe('§11 worked cascade through the API', () => {
    let s;
    let G1;
    let W1;
    let D1;
    let B1;
    let base;

    beforeAll(async () => {
      const r = env.nextRange('PKG-1', 500);
      s = r.start;
      ({ GSB: G1, WMM: W1 } = await approvedStack(r, ['EMBANKMENT', 'SUBGRADE', 'GSB', 'WMM']));
      D1 = await rfiIn(env, 'APPROVED', { layer: 'DBM', range: range(s, s + 400) });
      B1 = await rfiIn(env, 'SUBMITTED', { layer: 'BC', range: range(s, s + 400) });
      base = await km();
    });

    it('T5 preview: three flags, the rework, and the km impact, without writing anything', async () => {
      const before = await snapshot(env);
      const res = await preview('eng1', G1, s + 100, s + 300);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const impact = res.body.impact;
      expect(impact).toMatchObject({
        statusAfter: 'PARTLY_APPROVED',
        fullyRevoked: false,
        range: { start: s + 100, end: s + 300 },
        rework: { number: `${G1.number}/R1`, from: ch(s + 100), to: ch(s + 300) },
      });
      expect(impact.flagsToRaise.map((f) => [f.rfi.layer, f.from, f.to])).toEqual([
        ['WMM', ch(s + 100), ch(s + 300)],
        ['DBM', ch(s + 100), ch(s + 300)],
        ['BC', ch(s + 100), ch(s + 300)],
      ]);
      expect(impact.kmImpactByLayer.map((k) => [k.layer, k.deltaKm])).toEqual([
        ['GSB', -0.2],
        ['WMM', -0.2],
        ['DBM', -0.2],
        ['BC', 0],
      ]);
      expect(await snapshot(env)).toEqual(before);
    });

    it('T5 revoke G1 [s+100, s+300): RFI partly approved, rework draft, flags W1 D1 B1, km drop', async () => {
      const res = await revoke('eng1', G1, s + 100, s + 300);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.flagsRaised).toBe(3);
      G1 = res.body.rfi;
      expect(G1).toMatchObject({ status: 'PARTLY_APPROVED' });
      const rework = G1.revisions.find((r) => r.origin === 'REVOCATION_REWORK');
      expect(rework).toMatchObject({ status: 'DRAFT', range: { start: s + 100, end: s + 300 } });
      expect(rework.id).toBe(res.body.reworkId);

      for (const x of [W1, D1, B1]) {
        const flags = await openFlags(x.id);
        expect(flags.map((f) => [f.start_m, f.end_m])).toEqual([[s + 100, s + 300]]);
      }
      const after = await km();
      expect(after.GSB).toBeCloseTo(base.GSB - 0.2, 6);
      expect(after.WMM).toBeCloseTo(base.WMM - 0.2, 6);
      expect(after.DBM).toBeCloseTo(base.DBM - 0.2, 6);

      // the revocation is a fact on the original approval, which is unchanged
      const { rows } = await env.pool.query(
        `SELECT v.*, s.start_m AS seg_start, s.end_m AS seg_end FROM revocation v
         JOIN approval_segment s ON s.id = v.approval_segment_id WHERE s.rfi_id = $1`,
        [G1.id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        source: 'LAB_TEST',
        lab_test_ref: 'LAB-2026-114',
        start_m: s + 100,
        end_m: s + 300,
        seg_start: s,
        seg_end: s + 500,
      });
      const audit = (await auditRows(env, G1.id)).at(-1);
      expect(audit).toMatchObject({
        action: 'revoke',
        reason: 'Lab test failed: field density 92 %',
      });
      expect(audit.new_value).toMatchObject({
        status: 'PARTLY_APPROVED',
        flagsRaised: 3,
        labTestRef: 'LAB-2026-114',
      });
    });

    it('T6 an overlapping revocation is refused (ALREADY_REVOKED); the next part is revoked', async () => {
      const before = await snapshot(env, G1.id);
      const refused = await revoke('eng2', G1, s + 250, s + 450);
      const error = expectError(refused, 422, 'ALREADY_REVOKED');
      expect(error.message).toBe(`GSB already revoked on ${ch(s + 250)} to ${ch(s + 300)}`);
      expect(await snapshot(env, G1.id)).toEqual(before);

      const res = await revoke('eng2', G1, s + 300, s + 450);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      G1 = res.body.rfi;
      expect(G1.status).toBe('PARTLY_APPROVED');
      expect((await openFlags(D1.id)).map((f) => [f.start_m, f.end_m])).toEqual([
        [s + 100, s + 300],
        [s + 300, s + 400],
      ]);
      const after = await km();
      expect(after.GSB).toBeCloseTo(base.GSB - 0.35, 6);
      expect(after.WMM).toBeCloseTo(base.WMM - 0.35, 6);
      expect(after.DBM).toBeCloseTo(base.DBM - 0.3, 6);
    });

    it('T7 flag F1 resolved by REVOKE on W1: cascades to D1 and B1 (DEC-12, one piece)', async () => {
      const [f1] = await openFlags(W1.id);
      const w1 = await fresh('eng1', W1);
      const result = await resolveFlagByRevoke(env.prisma, await ctxOf('eng1'), {
        flagId: f1.id,
        expectedVersion: w1.version,
        reason: 'WMM on revoked GSB removed',
      });
      expect(result.pieces).toBe(1);
      const { rows } = await env.pool.query('SELECT * FROM risk_flag WHERE id = $1', [f1.id]);
      expect(rows[0]).toMatchObject({ resolution: 'REVOKED' });
      expect((await fresh('eng1', W1)).status).toBe('PARTLY_APPROVED');
      // DBM now carries a second flag piece for the same stretch (union counts once)
      const after = await km();
      expect(after.DBM).toBeCloseTo(base.DBM - 0.3, 6);
    });
  });

  async function ctxOf(key) {
    const user = await env.prisma.user.findUnique({
      where: { id: env.users[key].id },
      select: {
        id: true,
        role: true,
        companyId: true,
        packageAssignments: { select: { packageId: true }, orderBy: { packageId: 'asc' } },
      },
    });
    return { actor: toActor(user), now: env.clock(), requestId: 'test' };
  }

  it('DEC-12: a flag over an approval with a hole is resolved by revoking both pieces atomically', async () => {
    const r = env.nextRange('PKG-1', 100);
    const s = r.start;
    const { EMBANKMENT: E, SUBGRADE: S } = await approvedStack(r, ['EMBANKMENT', 'SUBGRADE']);
    // revoke EMBANKMENT [s+20, s+60): SUBGRADE flagged there
    expect((await revoke('eng1', E, s + 20, s + 60)).status).toBe(200);
    const [flag] = await openFlags(S.id);
    expect([flag.start_m, flag.end_m]).toEqual([s + 20, s + 60]);
    // a lab test also fails on SUBGRADE [s+30, s+40): a hole inside the flag
    const hole = await revoke('eng1', await fresh('eng1', S), s + 30, s + 40);
    expect(hole.status, JSON.stringify(hole.body)).toBe(200);
    expect((await openFlags(S.id)).map((f) => f.id)).toEqual([flag.id]); // still partly live

    const s1 = await fresh('eng1', S);
    const result = await resolveFlagByRevoke(env.prisma, await ctxOf('eng2'), {
      flagId: flag.id,
      expectedVersion: s1.version,
      reason: 'Subgrade on revoked embankment removed',
    });
    expect(result.pieces).toBe(2);
    const { rows: revs } = await env.pool.query(
      `SELECT v.start_m, v.end_m, v.operation_id, v.source, v.source_flag_id FROM revocation v
       JOIN approval_segment a ON a.id = v.approval_segment_id
       WHERE a.rfi_id = $1 AND v.source = 'FLAG_RESOLUTION' ORDER BY v.start_m`,
      [S.id],
    );
    expect(revs.map((v) => [v.start_m, v.end_m])).toEqual([
      [s + 20, s + 30],
      [s + 40, s + 60],
    ]);
    expect(new Set(revs.map((v) => v.operation_id)).size).toBe(1);
    expect(revs.every((v) => v.source_flag_id === flag.id)).toBe(true);
    const { rows } = await env.pool.query('SELECT * FROM risk_flag WHERE id = $1', [flag.id]);
    expect(rows[0].resolution).toBe('REVOKED');
    // two reworks, one per revoked piece (DB12)
    const detail = await fresh('eng1', S);
    expect(detail.revisions.filter((r) => r.origin === 'REVOCATION_REWORK')).toHaveLength(3);
  });

  it('drafts above are listed in the preview, not flagged; open RFIs above are flagged', async () => {
    const r = env.nextRange('PKG-1', 100);
    const s = r.start;
    const { EMBANKMENT: E } = await approvedStack(r, ['EMBANKMENT']);
    const draft = await rfiIn(env, 'DRAFT', { layer: 'SUBGRADE', range: range(s, s + 50) });
    const open = await rfiIn(env, 'SCHEDULED', {
      layer: 'SUBGRADE',
      range: range(s + 50, s + 100),
    });
    const res = await preview('eng1', E, s, s + 100);
    expect(res.status).toBe(200);
    expect(res.body.impact.affectedDrafts.map((d) => [d.rfi.id, d.from, d.to])).toEqual([
      [draft.id, ch(s), ch(s + 50)],
    ]);
    expect(res.body.impact.affectedDrafts[0].message).toBe(
      `Submission will be refused until EMBANKMENT is re-certified on ${ch(s)} to ${ch(s + 50)}`,
    );
    expect(res.body.impact.flagsToRaise.map((f) => f.rfi.id)).toEqual([open.id]);
    expect(res.body.impact.statusAfter).toBe('REVOKED');

    const done = await revoke('eng1', E, s, s + 100);
    expect(done.status).toBe(200);
    expect(done.body.rfi.status).toBe('REVOKED');
    expect(await openFlags(draft.id)).toHaveLength(0);
    expect((await openFlags(open.id)).map((f) => [f.start_m, f.end_m])).toEqual([
      [s + 50, s + 100],
    ]);
    // the open RFI can no longer be approved (own-layer risk) until the flag ends
    const inspected = await advance(env, await fresh('eng1', open), 'INSPECTED');
    const approve = await env.api.act('eng1', inspected.id, 'approve', {
      expectedVersion: inspected.version,
    });
    expectError(approve, 422, 'LAYER_NOT_CERTIFIED');
  });

  describe('refusals write nothing', () => {
    async function refused(res, status, code, rfiId) {
      return { error: expectError(await res, status, code), rfiId };
    }

    it('role, scope, status, version and input', async () => {
      const x = await rfiIn(env, 'APPROVED');
      const s = x.range.start;
      const before = await snapshot(env, x.id);
      await refused(revoke('conAlpha', x, s, s + 10), 403, 'FORBIDDEN_ROLE');
      await refused(revoke('pm', x, s, s + 10), 403, 'FORBIDDEN_ROLE');
      await refused(revoke('eng3', x, s, s + 10), 404, 'NOT_FOUND');
      await refused(revoke('eng1', x, s, s + 10, { labTestRef: ' ' }), 400, 'LAB_REF_REQUIRED');
      await refused(revoke('eng1', x, s, s + 10, { reason: '' }), 400, 'REASON_REQUIRED');
      await refused(
        revoke('eng1', x, s, s + 10, { expectedVersion: x.version - 1 }),
        409,
        'STALE_RFI',
      );
      await refused(revoke('eng1', x, s + 50, s + 150), 400, 'VALIDATION'); // outside the approval
      await refused(
        env.api.act('eng1', x.id, 'revoke', {
          expectedVersion: x.version,
          reason: 'x',
          labTestRef: 'L',
        }),
        400,
        'VALIDATION',
      ); // no range
      await refused(revoke('eng1', x, s, s + 10, { status: 'REVOKED' }), 400, 'VALIDATION');
      expect(await snapshot(env, x.id)).toEqual(before);

      const open = await rfiIn(env, 'INSPECTED');
      await refused(
        revoke('eng1', open, open.range.start, open.range.start + 10),
        409,
        'INVALID_TRANSITION',
      );
    });

    it('preview: engineers on the package only; bad input 400', async () => {
      const x = await rfiIn(env, 'APPROVED');
      const s = x.range.start;
      expectError(await preview('conAlpha', x, s, s + 10), 403, 'FORBIDDEN_ROLE');
      expectError(await preview('eng3', x, s, s + 10), 404, 'NOT_FOUND');
      expectError(
        await env.as.eng1.get(`/api/v1/rfis/${x.id}/revocation-impact`),
        400,
        'VALIDATION',
      );
      expectError(await preview('eng1', x, s + 10, s), 400, 'VALIDATION');
    });
  });
});
