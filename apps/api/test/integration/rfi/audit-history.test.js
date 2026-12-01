// Audit trail and status history of RFI commands (ARCHITECTURE §14; DB17,
// DEC-07): every successful command writes exactly one audit_log row for the
// RFI (entity 'rfi', the action, the actor and role, old and new values, the
// request id) stamped with the command clock; every status change writes one
// rfi_status_history row with the same clock, actor and request id; refused
// commands write nothing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import {
  actionInput,
  auditRows,
  createDraft,
  historyRows,
  rfiIn,
  setupRfiEnv,
  snapshot,
} from './support.js';

describe.skipIf(!TEST_URL)('RFI audit trail and status history', () => {
  let env;

  beforeAll(async () => {
    env = await setupRfiEnv();
  });

  afterAll(async () => {
    await env?.close();
  });

  const rid = (label) => `rfi-${label}-${Math.random().toString(36).slice(2, 10)}`;
  const withId = (requestId) => ({ headers: { 'X-Request-Id': requestId } });

  it('the whole lifecycle: one audit row per command with the command clock, actor and request id', async () => {
    const { api, users } = env;
    const r = env.nextRange();
    const steps = [];

    // create
    let requestId = rid('create');
    let res = await api.create(
      'conAlpha',
      {
        packageId: env.pkg['PKG-1'],
        layerId: env.layer.EMBANKMENT,
        from: r.from,
        to: r.to,
        description: 'audit me',
      },
      withId(requestId),
    );
    expect(res.status).toBe(201);
    expect(res.headers['x-request-id']).toBe(requestId);
    const id = res.body.rfi.id;
    const serial = res.body.rfi.serial;
    steps.push({
      action: 'create',
      who: 'conAlpha',
      requestId,
      at: env.clock.last,
      status: 'DRAFT',
    });

    // edit
    requestId = rid('edit');
    res = await api.patch(
      'conAlpha',
      id,
      { expectedVersion: 0, description: 'edited' },
      withId(requestId),
    );
    expect(res.status).toBe(200);
    steps.push({ action: 'edit', who: 'conAlpha', requestId, at: env.clock.last });

    // submit, schedule, inspect, reject
    const flow = [
      ['submit', 'conAlpha', 'SUBMITTED'],
      ['schedule', 'eng2', 'SCHEDULED'],
      ['inspect', 'eng1', 'INSPECTED'],
      ['reject', 'eng1', 'REJECTED'],
    ];
    let version = 1;
    for (const [action, who, status] of flow) {
      requestId = rid(action);
      res = await api.act(
        who,
        id,
        action,
        { expectedVersion: version, ...actionInput(action) },
        withId(requestId),
      );
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      version += 1;
      steps.push({ action, who, requestId, at: env.clock.last, status });
    }

    // revise -> a new RFI with its own audit row
    requestId = rid('revise');
    res = await api.act('conAlpha', id, 'revise', { expectedVersion: version }, withId(requestId));
    expect(res.status).toBe(201);
    const childId = res.body.rfi.id;
    const reviseAt = env.clock.last;

    // --- audit rows of the RFI: exactly one per command, in order
    const audit = await auditRows(env, id);
    expect(audit.map((a) => a.action)).toEqual(steps.map((s) => s.action));
    audit.forEach((row, i) => {
      const s = steps[i];
      expect(row.entity_type).toBe('rfi');
      expect(row.entity_id).toBe(id);
      expect(row.actor_id).toBe(users[s.who].id);
      expect(row.actor_role).toBe(users[s.who].role);
      expect(row.request_id).toBe(s.requestId);
      expect(row.created_at.toISOString()).toBe(s.at.toISOString());
    });

    // old / new values
    const [create, edit, submit, schedule, inspect, reject] = audit;
    expect(create.old_value).toBeNull();
    expect(create.new_value).toEqual({
      status: 'DRAFT',
      layerId: env.layer.EMBANKMENT,
      serial,
      revision: 0,
      range: { start: r.start, end: r.end },
      description: 'audit me',
    });
    expect(edit.old_value).toEqual({ description: 'audit me', version: 0 });
    expect(edit.new_value).toEqual({ description: 'edited', version: 1 });
    expect(submit.old_value).toEqual({ status: 'DRAFT', version: 1 });
    expect(submit.new_value).toEqual({ status: 'SUBMITTED', version: 2 });
    expect(schedule.new_value).toEqual({
      status: 'SCHEDULED',
      version: 3,
      scheduledFor: '2027-01-15T04:30:00.000Z',
    });
    expect(inspect.new_value).toEqual({
      status: 'INSPECTED',
      version: 4,
      inspectionNotes: 'Compaction verified at three points.',
    });
    expect(reject.old_value).toEqual({ status: 'INSPECTED', version: 4 });
    expect(reject.new_value).toEqual({ status: 'REJECTED', version: 5 });
    expect(reject.reason).toBe('Density below specification.');
    for (const row of [create, edit, submit, schedule, inspect]) expect(row.reason).toBeNull();

    // the revision's audit row
    const childAudit = await auditRows(env, childId);
    expect(childAudit).toHaveLength(1);
    expect(childAudit[0]).toMatchObject({
      action: 'revise',
      actor_id: users.conAlpha.id,
      actor_role: 'CONTRACTOR',
      request_id: requestId,
      old_value: null,
    });
    expect(childAudit[0].created_at.toISOString()).toBe(reviseAt.toISOString());

    // --- status history: one row per status change, same clock / actor / request id
    const history = await historyRows(env, id);
    const statusSteps = steps.filter((s) => s.status);
    expect(history).toHaveLength(statusSteps.length);
    let previous = null;
    history.forEach((h, i) => {
      const s = statusSteps[i];
      expect(h.from_status).toBe(previous);
      expect(h.to_status).toBe(s.status);
      expect(h.changed_by).toBe(users[s.who].id);
      expect(h.changed_at.toISOString()).toBe(s.at.toISOString());
      expect(h.request_id).toBe(s.requestId);
      expect(h.package_id).toBe(env.pkg['PKG-1']);
      previous = s.status;
    });

    // --- the detail timeline mirrors the history
    const detail = (await api.get('pm', id)).body.rfi;
    expect(detail.timeline).toEqual(
      statusSteps.map((s, i) => ({
        fromStatus: i === 0 ? null : statusSteps[i - 1].status,
        toStatus: s.status,
        at: s.at.toISOString(),
        by: { id: users[s.who].id, name: users[s.who].name },
      })),
    );
  });

  it('approve audits the approved range', async () => {
    const rfi = await rfiIn(env, 'APPROVED');
    const last = (await auditRows(env, rfi.id)).at(-1);
    expect(last.action).toBe('approve');
    expect(last.new_value).toEqual({
      status: 'APPROVED',
      version: rfi.version,
      approvedRange: rfi.range,
    });
    expect(last.created_at.toISOString()).toBe(rfi.decidedAt);
  });

  it('a request without X-Request-Id still gets a generated id in the audit and history rows', async () => {
    const draft = await createDraft(env);
    const res = await env.api.act('conAlpha', draft.id, 'submit', { expectedVersion: 0 });
    const generated = res.headers['x-request-id'];
    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
    expect((await auditRows(env, draft.id)).at(-1).request_id).toBe(generated);
    expect((await historyRows(env, draft.id)).at(-1).request_id).toBe(generated);
  });

  it('a malformed X-Request-Id is replaced, never stored', async () => {
    const draft = await createDraft(env);
    const res = await env.api.act(
      'conAlpha',
      draft.id,
      'submit',
      { expectedVersion: 0 },
      withId('bad id with spaces'),
    );
    expect(res.status).toBe(200);
    const stored = (await auditRows(env, draft.id)).at(-1).request_id;
    expect(stored).not.toBe('bad id with spaces');
    expect(stored).toBe(res.headers['x-request-id']);
  });

  describe('refused commands write nothing', () => {
    const REFUSALS = [
      ['stale version', 'DRAFT', 'conAlpha', 'submit', { expectedVersion: 3 }],
      ['wrong role', 'DRAFT', 'eng1', 'submit', null],
      ['out of scope', 'DRAFT', 'conBeta', 'submit', null],
      ['illegal transition', 'SUBMITTED', 'eng1', 'approve', null],
      ['bad input', 'INSPECTED', 'eng1', 'reject', { reason: ' ' }],
      ['rule violation', 'WMM', 'conAlpha', 'submit', null],
    ];

    it.each(REFUSALS)(
      '%s: no audit row, no history row',
      async (label, status, who, action, body) => {
        const rfi =
          status === 'WMM'
            ? await createDraft(env, { layer: 'WMM', range: { from: '10+000', to: '11+000' } })
            : await rfiIn(env, status);
        const before = await snapshot(env, rfi.id);
        const auditBefore = await auditRows(env, rfi.id);
        const res = await env.api.act(
          who,
          rfi.id,
          action,
          body ?? { expectedVersion: rfi.version, ...actionInput(action) },
          withId(rid('refused')),
        );
        expect(res.status, label).toBeGreaterThanOrEqual(400);
        expect(await auditRows(env, rfi.id)).toEqual(auditBefore);
        expect(await snapshot(env, rfi.id)).toEqual(before);
        const { rows } = await env.pool.query(
          "SELECT count(*)::int AS n FROM audit_log WHERE request_id LIKE 'rfi-refused-%'",
        );
        expect(rows[0].n).toBe(0);
      },
    );

    it('a refused create writes nothing (no audit row, no serial used)', async () => {
      const before = await snapshot(env);
      const res = await env.api.create(
        'eng1',
        { packageId: env.pkg['PKG-1'], layerId: env.layer.EMBANKMENT, from: '0+000', to: '0+010' },
        withId(rid('refused')),
      );
      expect(res.status).toBe(403);
      expect(await snapshot(env)).toEqual(before);
    });
  });
});
