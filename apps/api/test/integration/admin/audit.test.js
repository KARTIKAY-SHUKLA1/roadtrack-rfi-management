// Audit viewer API (brief core requirement 8; DEC-38): who, what, old value,
// new value and when, readable but never writable; scoped like everything else.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { expectError, rfiIn, setupRfiEnv } from '../rfi/support.js';

describe.skipIf(!TEST_URL)('GET /audit', () => {
  let env;
  let rfi;

  beforeAll(async () => {
    env = await setupRfiEnv();
    rfi = await rfiIn(env, 'INSPECTED');
  });

  afterAll(async () => {
    await env?.close();
  });

  it('lists the history of an RFI: who, role, action, old and new values, when, newest first', async () => {
    const res = await env.as.conAlpha.get(`/api/v1/audit?entityType=rfi&entityId=${rfi.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.entries.map((e) => e.action)).toEqual([
      'inspect',
      'schedule',
      'submit',
      'create',
    ]);
    const inspect = res.body.entries[0];
    expect(inspect).toMatchObject({
      entityType: 'rfi',
      entityId: rfi.id,
      actor: { id: env.users.eng1.id, name: env.users.eng1.name, role: 'ENGINEER' },
      oldValue: { status: 'SCHEDULED' },
      newValue: { status: 'INSPECTED' },
    });
    expect(Date.parse(inspect.at)).toBeGreaterThan(0);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('is scoped: other companies, unassigned engineers and browsing without an entity are 404', async () => {
    const q = `/api/v1/audit?entityType=rfi&entityId=${rfi.id}`;
    expectError(await env.as.conBeta.get(q), 404, 'NOT_FOUND');
    expectError(await env.as.eng3.get(q), 404, 'NOT_FOUND');
    expectError(await env.as.conAlpha.get('/api/v1/audit'), 404, 'NOT_FOUND');
    expectError(
      await env.as.eng1.get('/api/v1/audit?entityType=user&entityId=x'),
      404,
      'NOT_FOUND',
    );
  });

  it('admins and project managers browse everything with filters and pages', async () => {
    const first = await env.as.pm.get('/api/v1/audit?limit=2');
    expect(first.status).toBe(200);
    expect(first.body.entries).toHaveLength(2);
    expect(first.body.nextBefore).toBe(first.body.entries[1].id);
    const next = await env.as.pm.get(`/api/v1/audit?limit=2&before=${first.body.nextBefore}`);
    expect(next.body.entries[0].id).toBeLessThan(first.body.entries[1].id);
    const creates = await env.as.admin.get('/api/v1/audit?action=create&entityType=rfi&limit=200');
    expect(creates.body.entries.every((e) => e.action === 'create' && e.entityType === 'rfi')).toBe(
      true,
    );
    expectError(await env.as.pm.get('/api/v1/audit?limit=500'), 400, 'VALIDATION');
    expectError(await env.as.pm.get('/api/v1/audit?nope=1'), 400, 'VALIDATION');
  });

  it('never exposes password hashes; the audit log has no write route', async () => {
    const res = await env.as.admin.get('/api/v1/audit?entityType=user&limit=200');
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|password_hash|\$2[aby]\$/);
    const write = await env.as.admin.post('/api/v1/audit', {});
    expect(write.status).toBe(404);
  });
});
