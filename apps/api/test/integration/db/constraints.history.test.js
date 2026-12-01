// DB17 (DEC-07): every RFI insert and status change writes one
// rfi_status_history row stamped with the COMMAND clock and actor, never
// now(); history never goes backwards for one RFI.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  advance,
  command,
  createPackage,
  createRfi,
  editRange,
  inspect,
  schedule,
  seedReference,
  submit,
} from '../support/facts.js';

describe.skipIf(!TEST_URL)('RFI status history (DB17)', () => {
  let db;
  let ref;
  let EMB;
  beforeAll(async () => {
    db = await createTestDatabase();
    ref = await seedReference(db.pool);
    EMB = ref.layers.EMBANKMENT.id;
  });
  afterAll(async () => db?.drop());

  const history = async (rfiId) =>
    (
      await db.pool.query(
        `SELECT package_id, from_status, to_status, changed_at, changed_by, request_id
         FROM rfi_status_history WHERE rfi_id = $1 ORDER BY id`,
        [rfiId],
      )
    ).rows;

  it('records insert and each status change with the command clock, actor and request id', async () => {
    const pkg = await createPackage(db.pool, ref);
    const { contractor, engineer, engineer2 } = ref.users;
    const t1 = new Date('2026-03-01T09:00:00.123Z');
    const t2 = new Date('2026-03-02T10:30:00.456Z');
    const t3 = new Date('2026-03-05T08:00:00.000Z');
    const rfi = await command(
      db.pool,
      { packageId: pkg, actorId: contractor.id, at: t1, requestId: 'req-create' },
      async (q) =>
        submit(q, await createRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 })),
    );
    await command(db.pool, { packageId: pkg, actorId: engineer.id, at: t2 }, (q) =>
      schedule(q, rfi),
    );
    // a non-status update writes no history
    await command(
      db.pool,
      { packageId: pkg, actorId: engineer2.id, at: t3, requestId: 'req-3' },
      (q) =>
        q.query(`UPDATE rfi SET description = 'notes', version = version + 1 WHERE id = $1`, [
          rfi.id,
        ]),
    );
    await command(
      db.pool,
      { packageId: pkg, actorId: engineer2.id, at: t3, requestId: 'req-3' },
      (q) => inspect(q, rfi),
    );

    expect(await history(rfi.id)).toEqual([
      {
        package_id: pkg,
        from_status: null,
        to_status: 'DRAFT',
        changed_at: t1,
        changed_by: contractor.id,
        request_id: 'req-create',
      },
      {
        package_id: pkg,
        from_status: 'DRAFT',
        to_status: 'SUBMITTED',
        changed_at: t1,
        changed_by: contractor.id,
        request_id: 'req-create',
      },
      {
        package_id: pkg,
        from_status: 'SUBMITTED',
        to_status: 'SCHEDULED',
        changed_at: t2,
        changed_by: engineer.id,
        request_id: null,
      },
      {
        package_id: pkg,
        from_status: 'SCHEDULED',
        to_status: 'INSPECTED',
        changed_at: t3,
        changed_by: engineer2.id,
        request_id: 'req-3',
      },
    ]);
  });

  it('records the whole walk of one command with one timestamp (equal is not earlier)', async () => {
    const pkg = await createPackage(db.pool, ref);
    const at = new Date('2026-04-01T00:00:00Z');
    const { rfi } = await command(
      db.pool,
      { packageId: pkg, actorId: ref.users.engineer.id, at },
      async (q) =>
        advance(
          q,
          await createRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 }),
          'APPROVED',
        ),
    );
    const rows = await history(rfi.id);
    expect(rows.map((r) => r.to_status)).toEqual([
      'DRAFT',
      'SUBMITTED',
      'SCHEDULED',
      'INSPECTED',
      'APPROVED',
    ]);
    expect(new Set(rows.map((r) => r.changed_at.getTime()))).toEqual(new Set([at.getTime()]));
  });

  it("refuses a status change dated before the RFI's previous change (RT005)", async () => {
    const pkg = await createPackage(db.pool, ref);
    const rfi = await command(
      db.pool,
      { packageId: pkg, actorId: ref.users.contractor.id, at: new Date('2026-05-02T00:00:00Z') },
      (q) => createRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 }),
    );
    const err = await command(
      db.pool,
      {
        packageId: pkg,
        actorId: ref.users.contractor.id,
        at: new Date('2026-05-01T23:59:59.999Z'),
      },
      (q) => submit(q, rfi),
    ).catch((e) => e);
    expect(err).toMatchObject({ code: 'RT005' });
    expect(err.message).toMatch(
      /^DB17: status change of RFI .* is earlier than its previous change/,
    );
    expect(await history(rfi.id)).toHaveLength(1);
  });

  it('refuses an actor that is not a user (23503 rfi_status_history_changed_by_fkey)', async () => {
    const pkg = await createPackage(db.pool, ref);
    await expect(
      command(db.pool, { packageId: pkg, actorId: '44444444-4444-4444-8444-444444444444' }, (q) =>
        createRfi(q, {
          packageId: pkg,
          layerId: EMB,
          startM: 0,
          endM: 500,
          createdBy: ref.users.contractor.id,
        }),
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'rfi_status_history_changed_by_fkey' });
  });

  it('writes no history for a refused change', async () => {
    const pkg = await createPackage(db.pool, ref);
    const rfi = await command(db.pool, { packageId: pkg, actorId: ref.users.contractor.id }, (q) =>
      createRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 }),
    );
    await expect(
      command(db.pool, { packageId: pkg, actorId: ref.users.contractor.id }, (q) =>
        editRange(q, rfi, { startM: 0, endM: 30000 }),
      ),
    ).rejects.toMatchObject({ code: 'RT004' });
    expect((await history(rfi.id)).map((r) => r.to_status)).toEqual(['DRAFT']);
  });
});
