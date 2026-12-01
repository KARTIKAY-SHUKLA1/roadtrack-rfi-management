// Partial approval (M5; brief core requirement 3, panel step 3; ARCHITECTURE
// §8, BR-22, BR-32, BR-55): the engineer approves one proper part of an
// INSPECTED RFI, the RFI becomes PARTLY_APPROVED with an approval segment
// for exactly that part, each leftover piece becomes a DRAFT revision of the
// same number, and km done counts only the approved part.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { coverage, flagAbove, revoke } from '../support/facts.js';
import {
  advance,
  auditRows,
  ch,
  expectError,
  facts,
  rfiIn,
  rfiRow,
  setupRfiEnv,
  snapshot,
} from './support.js';

describe.skipIf(!TEST_URL)('RFI partial approval', () => {
  let env;

  beforeAll(async () => {
    env = await setupRfiEnv();
  });

  afterAll(async () => {
    await env?.close();
  });

  const partApprove = (who, rfi, body) =>
    env.api.act(who, rfi.id, 'partial-approve', { expectedVersion: rfi.version, ...body });

  async function progressOf(layerCode, pkg = 'PKG-1') {
    const res = await env.as.pm.get(`/api/v1/packages/${env.pkg[pkg]}/progress`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.layers.find((l) => l.layer === layerCode);
  }

  it('panel step 3: WMM 10+000-10+500, approve only 10+000-10+300 -> WMM km done 0.300', async () => {
    const before = await progressOf('WMM');
    expect(before.kmDone).toBe(0);

    const wmm = await rfiIn(env, 'INSPECTED', {
      layer: 'WMM',
      range: { start: 10000, end: 10500, from: '10+000', to: '10+500' },
    });
    const res = await partApprove('eng1', wmm, {
      from: '10+000',
      to: '10+300',
      reason: 'Edge compaction failed beyond 10+300',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rfi = res.body.rfi;
    expect(rfi).toMatchObject({
      status: 'PARTLY_APPROVED',
      version: wmm.version + 1,
      decisionReason: 'Edge compaction failed beyond 10+300',
      approval: { range: { start: 10000, end: 10300 }, chainage: { from: '10+000', to: '10+300' } },
    });
    // the rejected part is a new revision of the same number, for the contractor
    expect(rfi.revisions.map((r) => [r.number, r.status, r.range.start, r.range.end])).toEqual([
      [wmm.number, 'PARTLY_APPROVED', 10000, 10500],
      [`${wmm.number}/R1`, 'DRAFT', 10300, 10500],
    ]);

    const after = await progressOf('WMM');
    expect(after).toMatchObject({ approvedKm: 0.3, atRiskKm: 0, certifiedKm: 0.3, kmDone: 0.3 });
    expect(after.certified).toEqual([{ start: 10000, end: 10300 }]);
  });

  it('prefix, suffix and middle approvals produce 1, 1 and 2 leftovers in chainage order', async () => {
    const cases = [
      ['prefix', [0, 40], [[40, 100]]],
      ['suffix', [60, 100], [[0, 60]]],
      [
        'middle',
        [30, 70],
        [
          [0, 30],
          [70, 100],
        ],
      ],
    ];
    for (const [label, [a, b], expected] of cases) {
      const x = await rfiIn(env, 'INSPECTED');
      const s = x.range.start;
      const res = await partApprove('eng2', x, { from: ch(s + a), to: ch(s + b), reason: label });
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(200);
      const leftovers = res.body.rfi.revisions.filter((r) => r.origin === 'PARTIAL_LEFTOVER');
      expect(leftovers.map((r) => [r.range.start - s, r.range.end - s])).toEqual(expected);
      expect(leftovers.map((r) => r.revision)).toEqual(expected.map((_, i) => i + 1));
      expect(leftovers.every((r) => r.status === 'DRAFT' && r.serial === x.serial)).toBe(true);
      const segment = res.body.rfi.approval.range;
      expect([segment.start - s, segment.end - s]).toEqual([a, b]);
    }
  });

  it('writes one partApprove audit row and one create row per leftover, carrying the reason', async () => {
    const x = await rfiIn(env, 'INSPECTED');
    const s = x.range.start;
    const res = await partApprove('eng1', x, {
      from: ch(s + 20),
      to: ch(s + 50),
      reason: 'Middle only',
    });
    expect(res.status).toBe(200);
    const at = env.clock.last.toISOString();
    const parentAudit = (await auditRows(env, x.id)).at(-1);
    expect(parentAudit).toMatchObject({
      action: 'partApprove',
      actor_id: env.users.eng1.id,
      actor_role: 'ENGINEER',
      reason: 'Middle only',
      old_value: { status: 'INSPECTED', version: x.version },
    });
    expect(parentAudit.new_value).toMatchObject({
      status: 'PARTLY_APPROVED',
      version: x.version + 1,
      approvedRange: { start: s + 20, end: s + 50 },
    });
    expect(parentAudit.new_value.leftovers).toHaveLength(2);
    expect(parentAudit.created_at.toISOString()).toBe(at);
    for (const leftover of parentAudit.new_value.leftovers) {
      const rows = await auditRows(env, leftover.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ action: 'create', reason: 'Middle only' });
      expect(rows[0].new_value).toMatchObject({ origin: 'PARTIAL_LEFTOVER', parentId: x.id });
    }
  });

  describe('refusals (nothing is written)', () => {
    async function refused(who, x, body, status, code) {
      const before = await snapshot(env, x.id);
      const res = await partApprove(who, x, body);
      const error = expectError(res, status, code);
      expect(await snapshot(env, x.id)).toEqual(before);
      return error;
    }

    it('the whole range is not a partial approval -> 400 VALIDATION', async () => {
      const x = await rfiIn(env, 'INSPECTED');
      await refused(
        'eng1',
        x,
        { from: x.chainage.from, to: x.chainage.to, reason: 'all' },
        400,
        'VALIDATION',
      );
    });

    it('an approved part outside the RFI -> 400 VALIDATION', async () => {
      const x = await rfiIn(env, 'INSPECTED');
      const s = x.range.start;
      await refused(
        'eng1',
        x,
        { from: ch(s + 50), to: ch(s + 150), reason: 'x' },
        400,
        'VALIDATION',
      );
    });

    it('a missing reason -> 400 REASON_REQUIRED; missing or malformed chainage -> 400', async () => {
      const x = await rfiIn(env, 'INSPECTED');
      const s = x.range.start;
      await refused('eng1', x, { from: ch(s), to: ch(s + 10) }, 400, 'REASON_REQUIRED');
      await refused(
        'eng1',
        x,
        { from: ch(s), to: ch(s + 10), reason: '   ' },
        400,
        'REASON_REQUIRED',
      );
      await refused('eng1', x, { reason: 'no range' }, 400, 'VALIDATION');
      await refused('eng1', x, { from: '10+5', to: ch(s + 10), reason: 'x' }, 400, 'VALIDATION');
      await refused('eng1', x, { from: ch(s + 10), to: ch(s), reason: 'x' }, 400, 'VALIDATION');
      await refused(
        'eng1',
        x,
        { from: ch(s), to: ch(s + 10), reason: 'x', status: 'APPROVED' },
        400,
        'VALIDATION',
      );
    });

    it('wrong role -> 403, out of scope -> 404, not INSPECTED -> 409, stale version -> 409', async () => {
      const x = await rfiIn(env, 'INSPECTED');
      const s = x.range.start;
      const body = { from: ch(s), to: ch(s + 10), reason: 'x' };
      await refused('conAlpha', x, body, 403, 'FORBIDDEN_ROLE');
      await refused('pm', x, body, 403, 'FORBIDDEN_ROLE');
      await refused('eng3', x, body, 404, 'NOT_FOUND');
      const scheduled = await rfiIn(env, 'SCHEDULED');
      const t = scheduled.range.start;
      await refused(
        'eng1',
        scheduled,
        { from: ch(t), to: ch(t + 10), reason: 'x' },
        409,
        'INVALID_TRANSITION',
      );
      const before = await snapshot(env, x.id);
      const stale = await env.api.act('eng1', x.id, 'partial-approve', {
        ...body,
        expectedVersion: x.version - 1,
      });
      expectError(stale, 409, 'STALE_RFI');
      expect(await snapshot(env, x.id)).toEqual(before);
    });

    it('the approved part must stand on certified ground -> 422 LAYER_NOT_CERTIFIED', async () => {
      // SUBGRADE x on approved EMBANKMENT; then EMBANKMENT under the last 40 m is
      // revoked (x flagged there). Approving a part that reaches into it is refused.
      const r = env.nextRange();
      const emb = await rfiIn(env, 'APPROVED', { layer: 'EMBANKMENT', range: r });
      const x = await rfiIn(env, 'INSPECTED', { layer: 'SUBGRADE', range: r });
      await facts(env, {}, async (q) => {
        const { rows } = await q.query('SELECT * FROM approval_segment WHERE rfi_id = $1', [
          emb.id,
        ]);
        const revocation = await revoke(q, rows[0], { startM: r.start + 60, endM: r.end });
        await flagAbove(q, revocation);
      });
      const current = (await env.api.get('eng1', x.id)).body.rfi;
      const error = await refused(
        'eng1',
        current,
        { from: ch(r.start + 40), to: ch(r.start + 80), reason: 'x' },
        422,
        'LAYER_NOT_CERTIFIED',
      );
      const stretch = `${ch(r.start + 60)} to ${ch(r.start + 80)}`;
      expect(error.message).toBe(
        `EMBANKMENT not approved on ${stretch}. SUBGRADE is at risk on ${stretch}`,
      );
      // the clean part is still allowed
      const ok = await partApprove('eng1', current, {
        from: ch(r.start),
        to: ch(r.start + 60),
        reason: 'Clean part only',
      });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    });
  });

  it('leftovers follow the normal workflow: approved in full they restore the whole range', async () => {
    const x = await rfiIn(env, 'INSPECTED');
    const s = x.range.start;
    const res = await partApprove('eng1', x, {
      from: ch(s + 30),
      to: ch(s + 70),
      reason: 'middle',
    });
    expect(res.status).toBe(200);
    const leftovers = res.body.rfi.revisions.filter((r) => r.origin === 'PARTIAL_LEFTOVER');
    for (const leftover of leftovers) {
      const done = await advance(env, leftover, 'APPROVED');
      expect(done.status).toBe('APPROVED');
    }
    const certified = await coverage(
      env.pool,
      'rt_certified',
      env.pkg['PKG-1'],
      env.layer.EMBANKMENT,
    );
    expect(certified.some(([a, b]) => a <= s && b >= s + 100)).toBe(true);
  });

  it('a leftover draft may shrink but never cover the approved part (BR-22)', async () => {
    const x = await rfiIn(env, 'INSPECTED');
    const s = x.range.start;
    const res = await partApprove('eng1', x, { from: ch(s), to: ch(s + 40), reason: 'prefix' });
    const leftover = res.body.rfi.revisions.find((r) => r.origin === 'PARTIAL_LEFTOVER');
    const into = await env.api.patch('conAlpha', leftover.id, {
      expectedVersion: 0,
      from: ch(s + 30),
      to: ch(s + 100),
    });
    expectError(into, 400, 'VALIDATION');
    const shrink = await env.api.patch('conAlpha', leftover.id, {
      expectedVersion: 0,
      from: ch(s + 50),
      to: ch(s + 100),
    });
    expect(shrink.status, JSON.stringify(shrink.body)).toBe(200);
    expect(shrink.body.rfi.range).toEqual({ start: s + 50, end: s + 100 });
  });

  it('a rejected leftover is revised with the next number in the whole tree', async () => {
    const x = await rfiIn(env, 'INSPECTED');
    const s = x.range.start;
    const res = await partApprove('eng1', x, {
      from: ch(s + 30),
      to: ch(s + 70),
      reason: 'middle',
    });
    const [r1] = res.body.rfi.revisions.filter((r) => r.origin === 'PARTIAL_LEFTOVER');
    const rejected = await advance(env, r1, 'REJECTED');
    const revised = await env.api.act('conAlpha', rejected.id, 'revise', {
      expectedVersion: rejected.version,
    });
    expect(revised.status, JSON.stringify(revised.body)).toBe(201);
    expect(revised.body.rfi.number).toBe(`${x.number}/R3`);
    expect(revised.body.rfi.parentId).toBe(r1.id);
  });

  it('supersedes the RFI flags that only covered leftover metres (BR-55)', async () => {
    const r = env.nextRange();
    const emb = await rfiIn(env, 'APPROVED', { layer: 'EMBANKMENT', range: r });
    const x = await rfiIn(env, 'INSPECTED', { layer: 'SUBGRADE', range: r });
    // revoke EMBANKMENT under the last 40 m and flag what stands on it
    const [flag] = await facts(env, {}, async (q) => {
      const { rows } = await q.query('SELECT * FROM approval_segment WHERE rfi_id = $1', [emb.id]);
      const revocation = await revoke(q, rows[0], { startM: r.start + 60, endM: r.end });
      return flagAbove(q, revocation);
    });
    expect(flag.rfi_id).toBe(x.id);
    const current = (await env.api.get('eng1', x.id)).body.rfi;
    const res = await partApprove('eng1', current, {
      from: ch(r.start),
      to: ch(r.start + 50),
      reason: 'Foundation revoked at the end',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { rows } = await env.pool.query('SELECT resolution FROM risk_flag WHERE id = $1', [
      flag.id,
    ]);
    expect(rows[0].resolution).toBe('SUPERSEDED');
    expect((await auditRows(env, x.id)).at(-1).new_value.supersededFlags).toEqual([flag.id]);
    expect((await rfiRow(env, x.id)).status).toBe('PARTLY_APPROVED');
  });

  it('progress endpoint: scoped (404 out of scope), asOf in the past, strict query', async () => {
    const pkg1 = env.pkg['PKG-1'];
    expectError(await env.as.conBeta.get(`/api/v1/packages/${pkg1}/progress`), 404, 'NOT_FOUND');
    expectError(await env.as.eng3.get(`/api/v1/packages/${pkg1}/progress`), 404, 'NOT_FOUND');
    expectError(await env.as.pm.get(`/api/v1/packages/999999/progress`), 404, 'NOT_FOUND');
    expectError(
      await env.as.pm.get(`/api/v1/packages/${pkg1}/progress?asOf=yesterday`),
      400,
      'VALIDATION',
    );
    expectError(await env.as.pm.get(`/api/v1/packages/${pkg1}/progress?x=1`), 400, 'VALIDATION');
    // before any seeded approval nothing is done; the seeded GSB baseline counts now
    const past = await env.as.conAlpha.get(
      `/api/v1/packages/${pkg1}/progress?asOf=2026-01-01T00:00:00Z`,
    );
    expect(past.status).toBe(200);
    expect(past.body.layers.every((l) => l.kmDone === 0)).toBe(true);
    const now = await env.as.conAlpha.get(`/api/v1/packages/${pkg1}/progress`);
    expect(now.body.layers.map((l) => l.layer)).toEqual([
      'EMBANKMENT',
      'SUBGRADE',
      'GSB',
      'WMM',
      'DBM',
      'BC',
    ]);
    expect(now.body.layers.find((l) => l.layer === 'GSB').certified).toEqual(
      expect.arrayContaining([
        { start: 10000, end: 10500 },
        { start: 10700, end: 11000 },
      ]),
    );
    expect(now.headers['cache-control']).toBe('no-store');
  });
});
