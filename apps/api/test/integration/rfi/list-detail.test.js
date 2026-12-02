// The read side of /api/v1/rfis (ARCHITECTURE §16, §18; BR-61, DEC-29): the
// scoped list with its filters, the detail (number, range, approval,
// revisions, timeline, allowedActions per role and status), 404s that are
// identical for unknown, malformed and out-of-scope ids, and no internals.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { RESPONSE_INTERNALS, assertNoSecrets } from '../auth/support.js';
import { NOT_FOUND_BODY, RFIS, ch, createDraft, rfiIn, setupRfiEnv } from './support.js';

const VISIBLE = {
  admin: ['PKG-1', 'PKG-2'],
  pm: ['PKG-1', 'PKG-2'],
  eng1: ['PKG-1', 'PKG-2'],
  eng2: ['PKG-1'],
  eng3: ['PKG-2'],
  conAlpha: ['PKG-1'],
  conBeta: ['PKG-2'],
};

const SUMMARY_KEYS = [
  'id',
  'number',
  'packageId',
  'packageCode',
  'layer',
  'serial',
  'revision',
  'parentId',
  'origin',
  'status',
  'range',
  'chainage',
  'lengthM',
  'version',
  'updatedAt',
].sort();

const DETAIL_KEYS = [
  ...SUMMARY_KEYS,
  'description',
  'flags',
  'rootId',
  'originRevocationId',
  'createdBy',
  'createdAt',
  'submittedAt',
  'scheduledFor',
  'scheduledBy',
  'inspectedAt',
  'inspectedBy',
  'inspectionNotes',
  'decidedAt',
  'decidedBy',
  'decisionReason',
  'approval',
  'revisions',
  'timeline',
  'allowedActions',
].sort();

describe.skipIf(!TEST_URL)('RFI list and detail', () => {
  let env;
  const prepared = {}; // status -> detail on PKG-1
  let pkg2Rfi;
  let area; // a range on PKG-1 holding only this file's list fixtures

  beforeAll(async () => {
    env = await setupRfiEnv();
    for (const status of ['DRAFT', 'SUBMITTED', 'SCHEDULED', 'INSPECTED', 'APPROVED', 'REJECTED']) {
      prepared[status] = await rfiIn(env, status);
    }
    pkg2Rfi = await rfiIn(env, 'SUBMITTED', { pkg: 'PKG-2', engineer: 'eng3' });
    area = env.nextRange('PKG-1', 1000);
  });

  afterAll(async () => {
    await env?.close();
  });

  const list = async (who, query = '') => {
    const res = await env.api.list(who, query);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };

  describe('GET /rfis scope', () => {
    it.each(Object.keys(VISIBLE))('%s sees exactly the RFIs of their packages', async (who) => {
      const body = await list(who);
      expect(body.truncated).toBe(false);
      const codes = new Set(body.rfis.map((r) => r.packageCode));
      for (const code of codes) expect(VISIBLE[who]).toContain(code);

      const { rows } = await env.pool.query(
        'SELECT r.id FROM rfi r JOIN package p ON p.id = r.package_id WHERE p.code = ANY($1)',
        [VISIBLE[who]],
      );
      expect(body.rfis.map((r) => r.id).sort()).toEqual(rows.map((r) => r.id).sort());
      if (VISIBLE[who].includes('PKG-2')) expect(codes.has('PKG-2')).toBe(true);
      if (VISIBLE[who].includes('PKG-1')) expect(codes.has('PKG-1')).toBe(true);
    });

    it('summaries carry exactly the summary fields and no secrets', async () => {
      const res = await env.api.list('pm');
      assertNoSecrets(res.text, RESPONSE_INTERNALS);
      for (const r of res.body.rfis) expect(Object.keys(r).sort()).toEqual(SUMMARY_KEYS);
      expect(Object.keys(res.body).sort()).toEqual(['rfis', 'truncated']);
    });

    it('order: package, layer sequence, start chainage', async () => {
      const { rfis } = await list('pm');
      const { rows } = await env.pool.query('SELECT id, sequence FROM layer');
      const seq = Object.fromEntries(rows.map((l) => [l.id, l.sequence]));
      const key = (r) => [r.packageId, seq[r.layer.id], r.range.start, r.serial, r.revision];
      for (let i = 1; i < rfis.length; i += 1) {
        const a = key(rfis[i - 1]);
        const b = key(rfis[i]);
        const cmp = a.findIndex((v, j) => v !== b[j]);
        if (cmp !== -1) expect(a[cmp] < b[cmp], JSON.stringify([a, b])).toBe(true);
      }
    });

    it('an engineer filtering on a package they are not assigned to gets an empty list, not an error', async () => {
      expect((await list('eng2', `?packageId=${env.pkg['PKG-2']}`)).rfis).toEqual([]);
      expect((await list('conAlpha', `?packageId=${env.pkg['PKG-2']}`)).rfis).toEqual([]);
    });
  });

  describe('GET /rfis filters', () => {
    it('packageId', async () => {
      const { rfis } = await list('pm', `?packageId=${env.pkg['PKG-2']}`);
      expect(rfis.length).toBeGreaterThan(0);
      expect(new Set(rfis.map((r) => r.packageCode))).toEqual(new Set(['PKG-2']));
      expect(rfis.map((r) => r.id)).toContain(pkg2Rfi.id);
    });

    it('layerId (the seeded GSB approvals on PKG-1)', async () => {
      const { rfis } = await list(
        'conAlpha',
        `?layerId=${env.layer.GSB}&packageId=${env.pkg['PKG-1']}`,
      );
      expect(rfis.every((r) => r.layer.code === 'GSB')).toBe(true);
      const seeded = rfis.filter((r) => r.status === 'APPROVED').map((r) => r.chainage);
      expect(seeded).toEqual(
        expect.arrayContaining([
          { from: '10+000', to: '10+500' },
          { from: '10+700', to: '11+000' },
        ]),
      );
    });

    it.each(['DRAFT', 'SUBMITTED', 'SCHEDULED', 'INSPECTED', 'APPROVED', 'REJECTED'])(
      'status=%s',
      async (status) => {
        const { rfis } = await list('pm', `?status=${status}`);
        expect(rfis.every((r) => r.status === status)).toBe(true);
        expect(rfis.map((r) => r.id)).toContain(prepared[status].id);
      },
    );

    it('from/to selects RFIs overlapping the stretch (half-open: touching is out)', async () => {
      const a = await createDraft(env, {
        range: { from: ch(area.start), to: ch(area.start + 100) },
      });
      const b = await createDraft(env, {
        range: { from: ch(area.start + 100), to: ch(area.start + 300) },
      });
      const q = (from, to) =>
        list('conAlpha', `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`).then(
          (x) => x.rfis.map((r) => r.id).sort(),
        );
      expect(await q(ch(area.start), ch(area.start + 100))).toEqual([a.id]);
      expect(await q(ch(area.start + 100), ch(area.start + 101))).toEqual([b.id]);
      expect(await q(ch(area.start + 99), ch(area.start + 101))).toEqual([a.id, b.id].sort());
      expect(await q(ch(area.start + 300), ch(area.start + 400))).toEqual([]);
      expect(await q(ch(area.start + 50), ch(area.start + 60))).toEqual([a.id]);
    });

    it('filters combine', async () => {
      const { rfis } = await list(
        'eng1',
        `?packageId=${env.pkg['PKG-1']}&layerId=${env.layer.EMBANKMENT}&status=APPROVED&from=10%2B000&to=11%2B000`,
      );
      expect(rfis.map((r) => [r.number, r.chainage])).toEqual([
        ['PKG-1/EMBANKMENT/0001', { from: '10+000', to: '11+000' }],
      ]);
    });

    it.each([
      ['packageId=abc'],
      ['packageId=0'],
      ['packageId=-1'],
      ['packageId=1.5'],
      ['packageId=99999999999'],
      ['layerId=x'],
      ['status=FOO'],
      ['status=draft'],
      ['from=0%2B000'],
      ['to=0%2B100'],
      ['from=0%2B0&to=0%2B100'],
      ['from=0%2B100&to=0%2B000'],
      ['from=0%2B100&to=0%2B100'],
      ['foo=1'],
      ['packageId=1&packageId=2'],
    ])('?%s -> 400 VALIDATION', async (query) => {
      const res = await env.api.list('pm', `?${query}`);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    });
  });

  describe('GET /rfis/:id', () => {
    it('returns the full detail with exactly the documented fields and no secrets', async () => {
      const rfi = prepared.APPROVED;
      const res = await env.api.get('pm', rfi.id);
      expect(res.status).toBe(200);
      assertNoSecrets(res.text, RESPONSE_INTERNALS);
      expect(Object.keys(res.body)).toEqual(['rfi']);
      const d = res.body.rfi;
      expect(Object.keys(d).sort()).toEqual(DETAIL_KEYS);
      expect(Object.keys(d.createdBy).sort()).toEqual(['id', 'name']);
      expect(d.flags).toEqual([]); // risk flags of this RFI (M6b); none here
      expect(Object.keys(d.approval).sort()).toEqual([
        'approvedAt',
        'approvedBy',
        'chainage',
        'range',
      ]);
      expect(d.approval.range).toEqual(d.range);
      for (const r of d.revisions) expect(Object.keys(r).sort()).toEqual(SUMMARY_KEYS);
      for (const t of d.timeline)
        expect(Object.keys(t).sort()).toEqual(['at', 'by', 'fromStatus', 'toStatus']);
      expect(d.timeline.map((t) => t.toStatus)).toEqual([
        'DRAFT',
        'SUBMITTED',
        'SCHEDULED',
        'INSPECTED',
        'APPROVED',
      ]);
      expect(d.lengthM).toBe(d.range.end - d.range.start);
    });

    it('the seeded panel RFIs: numbers and approvals', async () => {
      const { rows } = await env.pool.query(
        `SELECT r.id, r.serial FROM rfi r JOIN layer l ON l.id = r.layer_id
         WHERE r.package_id = $1 AND l.code = 'GSB' AND r.status = 'APPROVED' ORDER BY r.start_m`,
        [env.pkg['PKG-1']],
      );
      const details = await Promise.all(rows.map((r) => env.api.get('eng1', r.id)));
      expect(
        details.map((d) => [d.body.rfi.number, d.body.rfi.chainage, d.body.rfi.approval.chainage]),
      ).toEqual([
        ['PKG-1/GSB/0001', { from: '10+000', to: '10+500' }, { from: '10+000', to: '10+500' }],
        ['PKG-1/GSB/0002', { from: '10+700', to: '11+000' }, { from: '10+700', to: '11+000' }],
      ]);
    });

    const ACTIONS_FOR = {
      DRAFT: { contractor: ['edit', 'submit'], engineer: [] },
      SUBMITTED: { contractor: [], engineer: ['schedule'] },
      SCHEDULED: { contractor: [], engineer: ['inspect'] },
      INSPECTED: { contractor: [], engineer: ['approve', 'reject', 'partApprove'] },
      APPROVED: { contractor: [], engineer: ['revoke'] },
      REJECTED: { contractor: ['revise'], engineer: [] },
    };
    const cases = [];
    for (const status of Object.keys(ACTIONS_FOR)) {
      cases.push([status, 'conAlpha', ACTIONS_FOR[status].contractor]);
      cases.push([status, 'eng1', ACTIONS_FOR[status].engineer]);
      cases.push([status, 'eng2', ACTIONS_FOR[status].engineer]);
      cases.push([status, 'pm', []]);
      cases.push([status, 'admin', []]);
    }

    it.each(cases)('allowedActions on %s for %s = %j', async (status, who, actions) => {
      const res = await env.api.get(who, prepared[status].id);
      expect(res.status).toBe(200);
      expect(res.body.rfi.allowedActions).toEqual(actions);
      expect(res.body.rfi.status).toBe(status);
    });

    it.each(['conBeta', 'eng3'])('%s gets the same 404 as for an unknown id', async (who) => {
      for (const rfi of Object.values(prepared)) {
        const res = await env.api.get(who, rfi.id);
        expect(res.status).toBe(404);
        expect(res.body).toEqual(NOT_FOUND_BODY);
      }
    });

    it.each([
      ['unknown uuid', '00000000-0000-4000-8000-000000000000'],
      ['malformed', 'abc'],
      ['numeric', '1'],
      ['uuid with junk', '00000000-0000-4000-8000-000000000000x'],
      ['sql-ish', "1'%20OR%20'1'='1"],
    ])('%s -> 404 with the identical body', async (_label, id) => {
      const res = await env.api.get('pm', id);
      expect(res.status).toBe(404);
      expect(res.body).toEqual(NOT_FOUND_BODY);
    });

    it('upper-case ids are accepted', async () => {
      const res = await env.api.get('pm', prepared.DRAFT.id.toUpperCase());
      expect(res.status).toBe(200);
      expect(res.body.rfi.id).toBe(prepared.DRAFT.id);
    });

    it('PKG-2 detail is visible to its contractor and engineers, numbered per package', async () => {
      for (const who of ['conBeta', 'eng1', 'eng3', 'pm', 'admin']) {
        const res = await env.api.get(who, pkg2Rfi.id);
        expect(res.status, who).toBe(200);
      }
      expect(pkg2Rfi.number).toMatch(/^PKG-2\/EMBANKMENT\/\d{4}$/);
      expect((await env.api.get('conAlpha', pkg2Rfi.id)).status).toBe(404);
    });

    it('list paths outside the API surface are 404', async () => {
      const res = await env.as.pm.get(`${RFIS}/${prepared.DRAFT.id}/history`);
      expect(res.status).toBe(404);
    });
  });
});
