// The RFI workflow over the API (ARCHITECTURE §7, §16; M4): the happy path
// DRAFT -> SUBMITTED -> SCHEDULED -> INSPECTED -> APPROVED with the columns
// each step sets, the approval segment and certified coverage; then every
// illegal transition and wrong-role call (action x status x role), which must
// be refused with the right code and leave the database untouched.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { coverage } from '../support/facts.js';
import {
  NOT_FOUND_BODY,
  actionInput,
  advance,
  auditRows,
  createDraft,
  expectError,
  historyRows,
  rfiIn,
  rfiRow,
  setupRfiEnv,
  snapshot,
} from './support.js';

describe.skipIf(!TEST_URL)('RFI workflow', () => {
  let env;

  beforeAll(async () => {
    env = await setupRfiEnv();
  });

  afterAll(async () => {
    await env?.close();
  });

  describe('happy path DRAFT -> APPROVED', () => {
    it('each step is taken by the right role and sets its columns; approval writes the segment and certifies the range', async () => {
      const { api, users } = env;
      const range = env.nextRange();
      const before = await coverage(
        env.pool,
        'rt_certified',
        env.pkg['PKG-1'],
        env.layer.EMBANKMENT,
      );
      expect(before.some(([s, e]) => s < range.end && e > range.start)).toBe(false);

      const draft = await createDraft(env, { range, description: 'Embankment fill' });
      expect(draft).toMatchObject({
        status: 'DRAFT',
        version: 0,
        revision: 0,
        range: { start: range.start, end: range.end },
        chainage: { from: range.from, to: range.to },
        description: 'Embankment fill',
        createdBy: { id: users.conAlpha.id, name: users.conAlpha.name },
      });

      // submit (contractor)
      let res = await api.act('conAlpha', draft.id, 'submit', { expectedVersion: 0 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const submitAt = env.clock.last;
      expect(res.body.rfi).toMatchObject({ status: 'SUBMITTED', version: 1 });
      expect(res.body.rfi.submittedAt).toBe(submitAt.toISOString());

      // schedule (engineer)
      const scheduledFor = '2027-02-03T04:30:00.000Z';
      res = await api.act('eng2', draft.id, 'schedule', { expectedVersion: 1, scheduledFor });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.rfi).toMatchObject({
        status: 'SCHEDULED',
        version: 2,
        scheduledFor,
        scheduledBy: { id: users.eng2.id, name: users.eng2.name },
      });

      // inspect (engineer)
      res = await api.act('eng1', draft.id, 'inspect', {
        expectedVersion: 2,
        inspectionNotes: '  Density 98% at 3 points.  ',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const inspectAt = env.clock.last;
      expect(res.body.rfi).toMatchObject({
        status: 'INSPECTED',
        version: 3,
        inspectedAt: inspectAt.toISOString(),
        inspectedBy: { id: users.eng1.id, name: users.eng1.name },
        inspectionNotes: 'Density 98% at 3 points.',
      });

      // approve (engineer)
      res = await api.act('eng1', draft.id, 'approve', { expectedVersion: 3 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const approveAt = env.clock.last;
      expect(res.body.rfi).toMatchObject({
        status: 'APPROVED',
        version: 4,
        decidedAt: approveAt.toISOString(),
        decidedBy: { id: users.eng1.id, name: users.eng1.name },
        decisionReason: null,
        approval: {
          range: { start: range.start, end: range.end },
          chainage: { from: range.from, to: range.to },
          approvedBy: { id: users.eng1.id, name: users.eng1.name },
          approvedAt: approveAt.toISOString(),
        },
        allowedActions: ['revoke'],
      });

      // the database row
      const row = await rfiRow(env, draft.id);
      expect(row).toMatchObject({
        status: 'APPROVED',
        version: 4,
        start_m: range.start,
        end_m: range.end,
        scheduled_by: users.eng2.id,
        inspected_by: users.eng1.id,
        inspection_notes: 'Density 98% at 3 points.',
        decided_by: users.eng1.id,
        decision_reason: null,
        created_by: users.conAlpha.id,
      });
      expect(row.submitted_at.toISOString()).toBe(submitAt.toISOString());
      expect(row.scheduled_for.toISOString()).toBe(scheduledFor);
      expect(row.inspected_at.toISOString()).toBe(inspectAt.toISOString());
      expect(row.decided_at.toISOString()).toBe(approveAt.toISOString());

      // exactly one segment, equal to the RFI range
      const { rows: segments } = await env.pool.query(
        'SELECT * FROM approval_segment WHERE rfi_id = $1',
        [draft.id],
      );
      expect(segments).toHaveLength(1);
      expect(segments[0]).toMatchObject({
        package_id: env.pkg['PKG-1'],
        layer_id: env.layer.EMBANKMENT,
        start_m: range.start,
        end_m: range.end,
        approved_by: users.eng1.id,
      });
      expect(segments[0].approved_at.toISOString()).toBe(approveAt.toISOString());

      // certified coverage grew by exactly the range
      const after = await coverage(
        env.pool,
        'rt_certified',
        env.pkg['PKG-1'],
        env.layer.EMBANKMENT,
      );
      const covers = after.some(([s, e]) => s <= range.start && e >= range.end);
      expect(covers).toBe(true);
      const total = (list) => list.reduce((sum, [s, e]) => sum + (e - s), 0);
      expect(total(after) - total(before)).toBe(range.end - range.start);

      // status history: create + four transitions
      const history = await historyRows(env, draft.id);
      expect(history.map((h) => [h.from_status, h.to_status])).toEqual([
        [null, 'DRAFT'],
        ['DRAFT', 'SUBMITTED'],
        ['SUBMITTED', 'SCHEDULED'],
        ['SCHEDULED', 'INSPECTED'],
        ['INSPECTED', 'APPROVED'],
      ]);
      expect(history.map((h) => h.changed_by)).toEqual([
        users.conAlpha.id,
        users.conAlpha.id,
        users.eng2.id,
        users.eng1.id,
        users.eng1.id,
      ]);
      expect((await auditRows(env, draft.id)).map((a) => a.action)).toEqual([
        'create',
        'submit',
        'schedule',
        'inspect',
        'approve',
      ]);
    });

    it('reject sets decidedAt/By and the trimmed reason; no segment is written', async () => {
      const rfi = await rfiIn(env, 'INSPECTED');
      const res = await env.api.act('eng2', rfi.id, 'reject', {
        expectedVersion: rfi.version,
        reason: '  Moisture content too high.  ',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.rfi).toMatchObject({
        status: 'REJECTED',
        version: rfi.version + 1,
        decidedAt: env.clock.last.toISOString(),
        decidedBy: { id: env.users.eng2.id, name: env.users.eng2.name },
        decisionReason: 'Moisture content too high.',
        approval: null,
      });
      const { rows } = await env.pool.query(
        'SELECT count(*)::int AS n FROM approval_segment WHERE rfi_id = $1',
        [rfi.id],
      );
      expect(rows[0].n).toBe(0);
    });

    it('PKG-2 works the same for its own contractor and engineer3', async () => {
      const rfi = await rfiIn(env, 'APPROVED', { pkg: 'PKG-2', engineer: 'eng3' });
      expect(rfi.status).toBe('APPROVED');
      expect(rfi.number).toMatch(/^PKG-2\/EMBANKMENT\/\d{4}$/);
      expect(rfi.decidedBy.id).toBe(env.users.eng3.id);
    });
  });

  // -------------------------------------------------------------------------
  // action x status x role
  // -------------------------------------------------------------------------

  const STATUSES = ['DRAFT', 'SUBMITTED', 'SCHEDULED', 'INSPECTED', 'APPROVED', 'REJECTED'];
  const ACTIONS = {
    edit: { role: 'CONTRACTOR', from: ['DRAFT'] },
    submit: { role: 'CONTRACTOR', from: ['DRAFT'] },
    schedule: { role: 'ENGINEER', from: ['SUBMITTED'] },
    inspect: { role: 'ENGINEER', from: ['SCHEDULED'] },
    approve: { role: 'ENGINEER', from: ['INSPECTED'] },
    reject: { role: 'ENGINEER', from: ['INSPECTED'] },
    revise: { role: 'CONTRACTOR', from: ['REJECTED'] },
  };
  // who: [role, in scope of PKG-1]
  const WHO = {
    conAlpha: ['CONTRACTOR', true],
    conBeta: ['CONTRACTOR', false],
    eng1: ['ENGINEER', true],
    eng2: ['ENGINEER', true],
    eng3: ['ENGINEER', false],
    pm: ['PROJECT_MANAGER', true],
    admin: ['ADMIN', true],
  };

  /** The expected refusal, or null when the call is legal. */
  function expected(action, status, who) {
    const [role, inScope] = WHO[who];
    const visible = inScope || role === 'PROJECT_MANAGER' || role === 'ADMIN';
    if (!visible) return [404, 'NOT_FOUND'];
    if (role !== ACTIONS[action].role) return [403, 'FORBIDDEN_ROLE'];
    if (!ACTIONS[action].from.includes(status)) return [409, 'INVALID_TRANSITION'];
    return null;
  }

  const cases = [];
  for (const action of Object.keys(ACTIONS)) {
    for (const status of STATUSES) {
      for (const who of Object.keys(WHO)) {
        const outcome = expected(action, status, who);
        if (outcome) cases.push({ action, status, who, httpStatus: outcome[0], code: outcome[1] });
      }
    }
  }

  describe('refused transitions', () => {
    const prepared = {}; // status -> detail

    beforeAll(async () => {
      for (const status of STATUSES) prepared[status] = await rfiIn(env, status);
    });

    function call(action, who, rfi) {
      const body = { expectedVersion: rfi.version, ...actionInput(action) };
      if (action === 'edit') return env.api.patch(who, rfi.id, { ...body, description: 'x' });
      return env.api.act(who, rfi.id, action, body);
    }

    it('the table covers every refusal (sanity)', () => {
      // 7 actions x 6 statuses x 7 users; the legal calls are edit and submit
      // by conAlpha on DRAFT, schedule/inspect/approve/reject by eng1 and
      // eng2 on their status, and revise by conAlpha on REJECTED.
      const legal = 7 * 6 * 7 - cases.length;
      expect(legal).toBe(2 + 2 * 4 + 1);
    });

    it.each(cases)(
      '$action on $status by $who -> $httpStatus $code, nothing written',
      async ({ action, status, who, httpStatus, code }) => {
        const rfi = prepared[status];
        const before = await snapshot(env, rfi.id);
        const res = await call(action, who, rfi);
        const error = expectError(res, httpStatus, code);
        if (httpStatus === 404) expect(res.body).toEqual(NOT_FOUND_BODY);
        if (code === 'INVALID_TRANSITION') expect(error.message).toContain(status);
        expect(await snapshot(env, rfi.id)).toEqual(before);
      },
    );
  });

  describe('check order', () => {
    it('role is checked before the version: PM with a stale version -> 403', async () => {
      const rfi = await rfiIn(env, 'INSPECTED');
      expectError(
        await env.api.act('pm', rfi.id, 'approve', { expectedVersion: 99 }),
        403,
        'FORBIDDEN_ROLE',
      );
    });

    it('scope is checked before everything: out-of-scope engineer with a stale version -> 404', async () => {
      const rfi = await rfiIn(env, 'INSPECTED');
      const res = await env.api.act('eng3', rfi.id, 'approve', { expectedVersion: 99 });
      expect(res.status).toBe(404);
      expect(res.body).toEqual(NOT_FOUND_BODY);
    });

    it('version is checked before the status: approve a DRAFT with a stale version -> STALE_RFI', async () => {
      const rfi = await rfiIn(env, 'DRAFT');
      const error = expectError(
        await env.api.act('eng1', rfi.id, 'approve', { expectedVersion: 7 }),
        409,
        'STALE_RFI',
      );
      expect(error.details.currentVersion).toBe(0);
    });

    it('status is checked before the action input: inspect a SUBMITTED RFI without notes -> 409', async () => {
      const rfi = await rfiIn(env, 'SUBMITTED');
      expectError(
        await env.api.act('eng1', rfi.id, 'inspect', { expectedVersion: rfi.version }),
        409,
        'INVALID_TRANSITION',
      );
    });

    it('status is checked before the action input: reject a SCHEDULED RFI without a reason -> 409', async () => {
      const rfi = await rfiIn(env, 'SCHEDULED');
      expectError(
        await env.api.act('eng1', rfi.id, 'reject', { expectedVersion: rfi.version }),
        409,
        'INVALID_TRANSITION',
      );
    });

    it('role is checked before the action input: a contractor scheduling with a malformed date -> 403', async () => {
      const rfi = await rfiIn(env, 'SUBMITTED');
      const res = await env.api.act('conAlpha', rfi.id, 'schedule', {
        expectedVersion: rfi.version,
        scheduledFor: 'next tuesday',
      });
      expectError(res, 403, 'FORBIDDEN_ROLE');
    });

    it('rules run last: a valid command on a range that breaks a rule -> 422 only after all else passes', async () => {
      // WMM over the panel gap, by the wrong role: the role wins.
      const draft = await createDraft(env, {
        layer: 'WMM',
        range: { from: '10+000', to: '11+000' },
      });
      expectError(
        await env.api.act('eng1', draft.id, 'submit', { expectedVersion: 0 }),
        403,
        'FORBIDDEN_ROLE',
      );
      expectError(
        await env.api.act('conAlpha', draft.id, 'submit', { expectedVersion: 1 }),
        409,
        'STALE_RFI',
      );
      expectError(
        await env.api.act('conAlpha', draft.id, 'submit', { expectedVersion: 0 }),
        422,
        'LAYER_NOT_CERTIFIED',
      );
    });
  });

  describe('action input', () => {
    it('schedule needs scheduledFor', async () => {
      const rfi = await rfiIn(env, 'SUBMITTED');
      const before = await snapshot(env, rfi.id);
      expectError(
        await env.api.act('eng1', rfi.id, 'schedule', { expectedVersion: rfi.version }),
        400,
        'VALIDATION',
      );
      expect(await snapshot(env, rfi.id)).toEqual(before);
    });

    it.each([
      ['not a date', 'next tuesday'],
      ['date only', '2027-01-15'],
      ['no offset', '2027-01-15T10:00:00'],
      ['empty', ''],
      ['epoch milliseconds (not ISO 8601)', 1_800_000_000_000],
      ['object', { at: '2027-01-15T10:00:00Z' }],
    ])('schedule refuses scheduledFor: %s -> 400', async (_label, scheduledFor) => {
      const rfi = await rfiIn(env, 'SUBMITTED');
      const before = await snapshot(env, rfi.id);
      const res = await env.api.act('eng1', rfi.id, 'schedule', {
        expectedVersion: rfi.version,
        scheduledFor,
      });
      expectError(res, 400, 'VALIDATION');
      expect(await snapshot(env, rfi.id)).toEqual(before);
    });

    it('schedule accepts an ISO date-time with an offset and stores the instant', async () => {
      const rfi = await rfiIn(env, 'SUBMITTED');
      const res = await env.api.act('eng1', rfi.id, 'schedule', {
        expectedVersion: rfi.version,
        scheduledFor: '2027-01-15T10:00:00+05:30',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.rfi.scheduledFor).toBe('2027-01-15T04:30:00.000Z');
    });

    it.each([
      ['missing', {}],
      ['blank', { inspectionNotes: '   ' }],
      ['not text', { inspectionNotes: 5 }],
    ])('inspect refuses inspectionNotes %s -> 400', async (_label, input) => {
      const rfi = await rfiIn(env, 'SCHEDULED');
      const before = await snapshot(env, rfi.id);
      expectError(
        await env.api.act('eng1', rfi.id, 'inspect', { expectedVersion: rfi.version, ...input }),
        400,
        'VALIDATION',
      );
      expect(await snapshot(env, rfi.id)).toEqual(before);
    });

    it.each([
      ['missing', {}],
      ['blank', { reason: '  ' }],
      ['not text', { reason: 42 }],
    ])('reject refuses a reason that is %s -> 400 REASON_REQUIRED', async (_label, input) => {
      const rfi = await rfiIn(env, 'INSPECTED');
      const before = await snapshot(env, rfi.id);
      expectError(
        await env.api.act('eng1', rfi.id, 'reject', { expectedVersion: rfi.version, ...input }),
        400,
        'REASON_REQUIRED',
      );
      expect(await snapshot(env, rfi.id)).toEqual(before);
    });

    it.each(['submit', 'approve'])('%s takes no input besides expectedVersion', async (action) => {
      const rfi = await rfiIn(env, action === 'submit' ? 'DRAFT' : 'INSPECTED');
      const who = action === 'submit' ? 'conAlpha' : 'eng1';
      const before = await snapshot(env, rfi.id);
      expectError(
        await env.api.act(who, rfi.id, action, { expectedVersion: rfi.version, note: 'hi' }),
        400,
        'VALIDATION',
      );
      expect(await snapshot(env, rfi.id)).toEqual(before);
    });

    it('a finished RFI cannot move on: approve twice -> 409 INVALID_TRANSITION with the current version', async () => {
      const rfi = await rfiIn(env, 'APPROVED');
      const error = expectError(
        await env.api.act('eng1', rfi.id, 'approve', { expectedVersion: rfi.version }),
        409,
        'INVALID_TRANSITION',
      );
      expect(error.message).toContain('APPROVED');
    });

    it('advance helper sanity: SCHEDULED after two steps', async () => {
      const rfi = await advance(env, await createDraft(env), 'SCHEDULED');
      expect(rfi).toMatchObject({ status: 'SCHEDULED', version: 2 });
    });
  });
});
