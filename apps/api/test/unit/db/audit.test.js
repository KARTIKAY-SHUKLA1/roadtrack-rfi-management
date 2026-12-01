import { describe, expect, it } from 'vitest';
import { writeAudit } from '../../../src/db/audit.js';

// Builds the row passed to Prisma; the insert itself is covered by the
// integration suite (test/integration/db/transactions.test.js).
function recorder() {
  const calls = [];
  const tx = {
    auditLog: {
      async create(args) {
        calls.push(args);
        return args.data;
      },
    },
  };
  return { calls, tx };
}

const at = new Date('2026-12-01T10:00:00.000Z');
const actor = { id: '7d3c8a5e-2b1f-4c6d-9e8a-1f2b3c4d5e6f', role: 'ENGINEER' };

describe('writeAudit', () => {
  it('maps the entry onto audit_log columns with created_at = at', async () => {
    const { tx, calls } = recorder();
    await writeAudit(tx, {
      entityType: 'rfi',
      entityId: 'abc',
      action: 'approve',
      actor,
      oldValue: { status: 'INSPECTED' },
      newValue: { status: 'APPROVED' },
      reason: 'ok',
      requestId: 'req-1',
      at,
    });
    expect(calls).toEqual([
      {
        data: {
          entityType: 'rfi',
          entityId: 'abc',
          action: 'approve',
          actorId: actor.id,
          actorRole: 'ENGINEER',
          oldValue: { status: 'INSPECTED' },
          newValue: { status: 'APPROVED' },
          reason: 'ok',
          requestId: 'req-1',
          createdAt: at,
        },
      },
    ]);
  });

  it('stores system actions and absent values as NULL', async () => {
    const { tx, calls } = recorder();
    await writeAudit(tx, { entityType: 'package', entityId: 7, action: 'create', at });
    expect(calls[0].data).toEqual({
      entityType: 'package',
      entityId: '7',
      action: 'create',
      actorId: null,
      actorRole: null,
      reason: null,
      requestId: null,
      createdAt: at,
    });
  });

  it.each([
    ['entityType', { entityType: ' ' }],
    ['entityId', { entityId: '' }],
    ['entityId', { entityId: {} }],
    ['action', { action: undefined }],
    ['at', { at: 'yesterday' }],
    ['at', { at: new Date(NaN) }],
  ])('refuses an invalid %s', async (field, change) => {
    const { tx } = recorder();
    const entry = { entityType: 'rfi', entityId: 'x', action: 'submit', at, ...change };
    await expect(writeAudit(tx, entry)).rejects.toThrow(new RegExp(`writeAudit: ${field}`));
  });
});
