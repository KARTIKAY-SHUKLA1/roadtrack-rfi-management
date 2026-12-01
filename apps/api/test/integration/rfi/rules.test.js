// Business rules at submit and approve (ARCHITECTURE §9; BR-30, BR-31, BR-32,
// BR-55): the panel's layer check (P2), the overlap rule, the not-at-risk
// rule, the re-check of the lower layer at approval, and the supersession of
// a rejected RFI's open flags. Revocations and risk flags cannot be created
// through the API yet (M5/M6), so they are written with facts.js under the
// package lock, exactly as those commands will write them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { approvedRfi, coverage, flagAbove, getRfi, resolveFlag, revoke } from '../support/facts.js';
import {
  advance,
  auditRows,
  ch,
  createDraft,
  expectError,
  facts,
  rfiIn,
  setupRfiEnv,
  snapshot,
} from './support.js';

describe.skipIf(!TEST_URL)('RFI rules', () => {
  let env;

  beforeAll(async () => {
    env = await setupRfiEnv();
  });

  afterAll(async () => {
    await env?.close();
  });

  /** Asserts a refused rule check with nothing written; returns the error. */
  async function refused(who, rfi, action, status, code, body = {}) {
    const before = await snapshot(env, rfi.id);
    const res = await env.api.act(who, rfi.id, action, { expectedVersion: rfi.version, ...body });
    const error = expectError(res, status, code);
    expect(await snapshot(env, rfi.id)).toEqual(before);
    expect(error.details.violations[0].code).toBe(code);
    return error;
  }

  /** An approved layer stack bottom-up over `range` on PKG-1, through the API. */
  async function approvedStack(range, codes) {
    const out = {};
    for (const layer of codes) out[layer] = await rfiIn(env, 'APPROVED', { layer, range });
    return out;
  }

  describe('panel step 2: the layer rule at submission', () => {
    it('WMM 10+000-11+000 over the GSB gap -> 422 with exactly "GSB not approved on 10+500 to 10+700"', async () => {
      const draft = await createDraft(env, {
        layer: 'WMM',
        range: { from: '10+000', to: '11+000' },
      });
      const error = await refused('conAlpha', draft, 'submit', 422, 'LAYER_NOT_CERTIFIED');
      expect(error.message).toBe('GSB not approved on 10+500 to 10+700');
      expect(error.details.violations).toHaveLength(1);
      expect(error.details.violations[0]).toMatchObject({
        code: 'LAYER_NOT_CERTIFIED',
        message: 'GSB not approved on 10+500 to 10+700',
        details: { layer: 'GSB', missing: [{ start: 10500, end: 10700 }], atRisk: [] },
      });
      expect((await env.api.get('conAlpha', draft.id)).body.rfi.status).toBe('DRAFT');
    });

    it('WMM on the certified part 10+000-10+500 is accepted', async () => {
      const draft = await createDraft(env, {
        layer: 'WMM',
        range: { from: '10+000', to: '10+500' },
      });
      const res = await env.api.act('conAlpha', draft.id, 'submit', { expectedVersion: 0 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.rfi.status).toBe('SUBMITTED');
    });

    it('a layer with nothing below approved lists the whole range (SUBGRADE on fresh ground)', async () => {
      const r = env.nextRange();
      const draft = await createDraft(env, { layer: 'SUBGRADE', range: r });
      const error = await refused('conAlpha', draft, 'submit', 422, 'LAYER_NOT_CERTIFIED');
      expect(error.message).toBe(`EMBANKMENT not approved on ${r.from} to ${r.to}`);
    });

    it('the bottom layer has no prerequisite', async () => {
      const rfi = await rfiIn(env, 'SUBMITTED', { layer: 'EMBANKMENT' });
      expect(rfi.status).toBe('SUBMITTED');
    });
  });

  describe('overlap rule (BR-31)', () => {
    it('a second open RFI overlapping on the same layer -> 409 OVERLAP naming the stretch', async () => {
      const r = env.nextRange('PKG-1', 200);
      const first = await rfiIn(env, 'SUBMITTED', {
        range: { from: ch(r.start), to: ch(r.start + 100) },
      });
      expect(first.range).toEqual({ start: r.start, end: r.start + 100 });
      const second = await createDraft(env, { range: { from: ch(r.start + 50), to: r.to } });
      expect(second.range).toEqual({ start: r.start + 50, end: r.end });
      const error = await refused('conAlpha', second, 'submit', 409, 'OVERLAP');
      expect(error.details.violations).toHaveLength(1);
      expect(error.details.violations[0].details).toMatchObject({
        layer: 'EMBANKMENT',
        rfiId: first.id,
        status: 'SUBMITTED',
        overlap: [{ start: r.start + 50, end: r.start + 100 }],
      });
    });

    it.each(['SCHEDULED', 'INSPECTED'])('an %s RFI reserves its range too', async (status) => {
      const r = env.nextRange();
      await rfiIn(env, status, { range: r });
      const second = await createDraft(env, { range: r });
      await refused('conAlpha', second, 'submit', 409, 'OVERLAP');
    });

    it('submit over approved coverage -> 409 OVERLAP (seeded embankment 10+000-11+000)', async () => {
      const draft = await createDraft(env, { range: { from: '10+400', to: '10+600' } });
      const error = await refused('conAlpha', draft, 'submit', 409, 'OVERLAP');
      expect(error.message).toBe('EMBANKMENT is already approved on 10+400 to 10+600');
    });

    it('touching ranges do not overlap (half-open): 11+000-11+100 next to the approved embankment', async () => {
      const draft = await createDraft(env, { range: { from: '11+000', to: '11+100' } });
      const res = await env.api.act('conAlpha', draft.id, 'submit', { expectedVersion: 0 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      // and one touching it from the other side of an open RFI
      const next = await createDraft(env, { range: { from: '11+100', to: '11+200' } });
      const res2 = await env.api.act('conAlpha', next.id, 'submit', { expectedVersion: 0 });
      expect(res2.status, JSON.stringify(res2.body)).toBe(200);
    });

    it('overlapping DRAFTs are allowed (drafts reserve nothing), the first submit wins', async () => {
      const r = env.nextRange();
      const a = await createDraft(env, { range: r });
      const b = await createDraft(env, { range: r });
      expect(a.id).not.toBe(b.id);
      const res = await env.api.act('conAlpha', a.id, 'submit', { expectedVersion: 0 });
      expect(res.status).toBe(200);
      await refused('conAlpha', b, 'submit', 409, 'OVERLAP');
    });

    it('rejected RFIs reserve nothing', async () => {
      const r = env.nextRange();
      await rfiIn(env, 'REJECTED', { range: r });
      const again = await rfiIn(env, 'SUBMITTED', { range: r });
      expect(again.status).toBe('SUBMITTED');
    });

    it('different packages are independent', async () => {
      const r = env.nextRange('PKG-2');
      const onPkg1 = await rfiIn(env, 'SUBMITTED', { range: r });
      const onPkg2 = await rfiIn(env, 'SUBMITTED', { pkg: 'PKG-2', range: r, engineer: 'eng3' });
      expect([onPkg1.status, onPkg2.status]).toEqual(['SUBMITTED', 'SUBMITTED']);
    });

    it('different layers are independent: approvals and open RFIs of other layers do not block', async () => {
      const r = env.nextRange();
      await approvedStack(r, ['EMBANKMENT']);
      const subgrade = await rfiIn(env, 'SUBMITTED', { layer: 'SUBGRADE', range: r });
      expect(subgrade.status).toBe('SUBMITTED');
      // the panel area: WMM on 10+700-11+000 with GSB, SUBGRADE, EMBANKMENT approved under it
      const wmm = await rfiIn(env, 'SUBMITTED', {
        layer: 'WMM',
        range: { from: '10+700', to: '11+000' },
      });
      expect(wmm.status).toBe('SUBMITTED');
    });

    it('approve does not re-run the overlap rule against its own range', async () => {
      const rfi = await rfiIn(env, 'APPROVED');
      expect(rfi.status).toBe('APPROVED');
    });
  });

  describe('approve re-checks the lower layer (BR-30)', () => {
    it('lower layer revoked after submission -> 422 LAYER_NOT_CERTIFIED, nothing written', async () => {
      const r = env.nextRange();
      const stack = await approvedStack(r, ['EMBANKMENT', 'SUBGRADE']);
      const gsb = await rfiIn(env, 'INSPECTED', { layer: 'GSB', range: r });

      // revoke the middle half of the SUBGRADE approval and flag what stands on it
      const half = { start: r.start + 25, end: r.start + 75 };
      await facts(env, {}, async (q) => {
        const { rows } = await q.query('SELECT * FROM approval_segment WHERE rfi_id = $1', [
          stack.SUBGRADE.id,
        ]);
        const revocation = await revoke(q, rows[0], { startM: half.start, endM: half.end });
        const flags = await flagAbove(q, revocation);
        expect(flags.map((f) => f.rfi_id)).toEqual([gsb.id]);
      });

      const error = await refused('eng1', gsb, 'approve', 422, 'LAYER_NOT_CERTIFIED');
      const stretch = `${ch(half.start)} to ${ch(half.end)}`;
      expect(error.message).toBe(
        `SUBGRADE not approved on ${stretch}. GSB is at risk on ${stretch}`,
      );
      expect(error.details.violations.map((v) => v.code)).toEqual([
        'LAYER_NOT_CERTIFIED',
        'AT_RISK',
      ]);
      const { rows } = await env.pool.query(
        'SELECT count(*)::int AS n FROM approval_segment WHERE rfi_id = $1',
        [gsb.id],
      );
      expect(rows[0].n).toBe(0);
    });
  });

  describe('not-at-risk (BR-32) and supersession on reject (BR-55)', () => {
    /**
     * GSB RFI X (INSPECTED) on certified ground; the EMBANKMENT under it is
     * revoked (flags on the SUBGRADE approval and on X), re-approved, and the
     * SUBGRADE flag cleared. Now the lower layer is certified again but X
     * still carries its own open flag.
     */
    async function inspectedWithOwnFlag() {
      const r = env.nextRange();
      const stack = await approvedStack(r, ['EMBANKMENT', 'SUBGRADE']);
      const x = await rfiIn(env, 'INSPECTED', { layer: 'GSB', range: r });
      const flags = await facts(env, {}, async (q) => {
        const { rows } = await q.query('SELECT * FROM approval_segment WHERE rfi_id = $1', [
          stack.EMBANKMENT.id,
        ]);
        const revocation = await revoke(q, rows[0], { startM: r.start, endM: r.end });
        return flagAbove(q, revocation);
      });
      expect(flags.map((f) => f.rfi_id).sort()).toEqual([stack.SUBGRADE.id, x.id].sort());
      await facts(env, {}, async (q) => {
        await approvedRfi(q, {
          packageId: env.pkg['PKG-1'],
          layerId: env.layer.EMBANKMENT,
          startM: r.start,
          endM: r.end,
          createdBy: env.users.conAlpha.id,
        });
      });
      await facts(env, {}, async (q) => {
        await resolveFlag(
          q,
          flags.find((f) => f.rfi_id === stack.SUBGRADE.id),
          {
            resolution: 'CLEARED',
          },
        );
      });
      const certifiedSubgrade = await coverage(
        env.pool,
        'rt_certified',
        env.pkg['PKG-1'],
        env.layer.SUBGRADE,
      );
      expect(certifiedSubgrade.some(([s, e]) => s <= r.start && e >= r.end)).toBe(true);
      return { r, x, flag: flags.find((f) => f.rfi_id === x.id) };
    }

    it('approve with an open own-layer flag -> 422 AT_RISK, nothing written', async () => {
      const { r, x } = await inspectedWithOwnFlag();
      const error = await refused('eng1', x, 'approve', 422, 'AT_RISK');
      expect(error.message).toBe(`GSB is at risk on ${r.from} to ${r.to}`);
      expect(error.details.violations).toHaveLength(1);
    });

    it('reject supersedes the open flags of the rejected RFI and audits each one', async () => {
      const { r, x, flag } = await inspectedWithOwnFlag();
      const res = await env.api.act('eng2', x.id, 'reject', {
        expectedVersion: x.version,
        reason: 'Foundation revoked under it',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const at = env.clock.last;

      const { rows } = await env.pool.query('SELECT * FROM risk_flag WHERE id = $1', [flag.id]);
      expect(rows[0]).toMatchObject({
        resolution: 'SUPERSEDED',
        resolved_by: env.users.eng2.id,
      });
      expect(rows[0].resolved_at.toISOString()).toBe(at.toISOString());

      const flagAudit = await auditRows(env, flag.id, 'risk_flag');
      expect(flagAudit).toHaveLength(1);
      expect(flagAudit[0]).toMatchObject({
        action: 'supersede',
        actor_id: env.users.eng2.id,
        actor_role: 'ENGINEER',
        old_value: { resolution: null },
        new_value: { resolution: 'SUPERSEDED' },
        reason: 'RFI rejected',
      });
      expect(flagAudit[0].created_at.toISOString()).toBe(at.toISOString());

      const rfiAudit = (await auditRows(env, x.id)).at(-1);
      expect(rfiAudit.action).toBe('reject');
      expect(rfiAudit.new_value.supersededFlags).toEqual([flag.id]);

      // nothing is at risk any more: a fresh GSB RFI on the same range can go in
      const open = await coverage(env.pool, 'rt_open_risk', env.pkg['PKG-1'], env.layer.GSB);
      expect(open.some(([s, e]) => s < r.end && e > r.start)).toBe(false);
      const again = await rfiIn(env, 'SUBMITTED', { layer: 'GSB', range: r });
      expect(again.status).toBe('SUBMITTED');
    });

    it('submit with an open own-layer flag -> 422 AT_RISK (first violation)', async () => {
      const { r, x } = await inspectedWithOwnFlag();
      // a draft over X's flagged range: at risk, and overlapping the open X
      const draft = await createDraft(env, { layer: 'GSB', range: r });
      const error = await refused('conAlpha', draft, 'submit', 422, 'AT_RISK');
      expect(error.details.violations.map((v) => v.code)).toEqual(['AT_RISK', 'OVERLAP']);
      expect(error.details.violations[1].details.rfiId).toBe(x.id);
    });

    it('reject of an RFI without flags supersedes nothing', async () => {
      const rfi = await rfiIn(env, 'REJECTED');
      const last = (await auditRows(env, rfi.id)).at(-1);
      expect(last.action).toBe('reject');
      expect(last.new_value.supersededFlags).toBeUndefined();
      expect(last.reason).toBe('Density below specification.');
    });

    it('fixture sanity: facts helpers see the API rows', async () => {
      const rfi = await advance(env, await createDraft(env), 'SUBMITTED');
      expect((await getRfi(env.pool, rfi.id)).status).toBe('SUBMITTED');
    });
  });

  describe('range inside the package', () => {
    it.each([
      ['beyond the end', '19+950', '20+050'],
      ['entirely outside', '25+000', '25+100'],
    ])('create %s -> 422 RANGE_OUTSIDE_PACKAGE, nothing written', async (_l, from, to) => {
      const before = await snapshot(env);
      const res = await env.api.create('conAlpha', {
        packageId: env.pkg['PKG-1'],
        layerId: env.layer.EMBANKMENT,
        from,
        to,
      });
      const error = expectError(res, 422, 'RANGE_OUTSIDE_PACKAGE');
      expect(error.details.violations[0].code).toBe('RANGE_OUTSIDE_PACKAGE');
      expect(await snapshot(env)).toEqual(before);
    });
  });
});
