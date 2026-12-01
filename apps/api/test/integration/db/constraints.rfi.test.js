// RFI rows: DB1 (open RFIs never overlap), DB6 (submission never overlaps
// effective approved coverage), DB7 (package lock), DB8 (range CHECK), DB3
// (inside the package), DB14 (RFI number), DB16 (status rules and version),
// the §7 column guards and the command context (RT008).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  advance,
  approvedRfi,
  command,
  createPackage,
  createRfi,
  editRange,
  getRfi,
  revoke,
  schedule,
  seedReference,
  submit,
  updateRfi,
} from '../support/facts.js';

describe.skipIf(!TEST_URL)('RFI rows (DB1, DB3, DB6, DB7, DB8, DB14, DB16)', () => {
  let db;
  let ref;
  let EMB;
  beforeAll(async () => {
    db = await createTestDatabase();
    ref = await seedReference(db.pool);
    EMB = ref.layers.EMBANKMENT.id;
  });
  afterAll(async () => db?.drop());

  const run = (packageId, fn, options = {}) =>
    command(db.pool, { packageId, actorId: ref.users.engineer.id, ...options }, fn);
  const draft = (q, pkg, startM, endM, layerId = EMB) =>
    createRfi(q, { packageId: pkg, layerId, startM, endM });

  describe('DB1 open RFIs on one layer never overlap', () => {
    it('accepts touching open RFIs, overlapping drafts and other layers', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, async (q) => {
        await submit(q, await draft(q, pkg, 0, 500));
        await submit(q, await draft(q, pkg, 500, 1000));
        await draft(q, pkg, 200, 700);
        await draft(q, pkg, 300, 800);
      });
      const { rows } = await db.pool.query(
        `SELECT status, count(*)::int AS n FROM rfi WHERE package_id = $1 GROUP BY status ORDER BY status`,
        [pkg],
      );
      expect(rows).toEqual([
        { status: 'DRAFT', n: 2 },
        { status: 'SUBMITTED', n: 2 },
      ]);
    });

    it('refuses a second overlapping open RFI (23P01 rfi_open_no_overlap)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, async (q) => advance(q, await draft(q, pkg, 0, 500), 'INSPECTED'));
      await expect(
        run(pkg, async (q) => submit(q, await draft(q, pkg, 499, 600))),
      ).rejects.toMatchObject({ code: '23P01', constraint: 'rfi_open_no_overlap' });
    });

    it('frees the metres once the RFI is decided', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, async (q) => advance(q, await draft(q, pkg, 0, 500), 'REJECTED'));
      const rfi = await run(pkg, async (q) => submit(q, await draft(q, pkg, 0, 500)));
      expect(rfi.status).toBe('SUBMITTED');
    });
  });

  describe('DB6 a submission never overlaps effective approved coverage', () => {
    it('accepts a submission on revoked metres and next to approved ones', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, async (q) => {
        const { segment } = await approvedRfi(q, {
          packageId: pkg,
          layerId: EMB,
          startM: 0,
          endM: 500,
        });
        await revoke(q, segment, { startM: 200, endM: 300 });
        await submit(q, await draft(q, pkg, 200, 300));
        await submit(q, await draft(q, pkg, 500, 900));
      });
    });

    it('refuses a submission overlapping approved metres (RT003)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, (q) => approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 }));
      const err = await run(pkg, async (q) => submit(q, await draft(q, pkg, 450, 900))).catch(
        (e) => e,
      );
      expect(err).toMatchObject({ code: 'RT003' });
      expect(err.message).toMatch(
        /^DB6: submitted RFI .* overlaps effective approved coverage \{\[450,500\)\}/,
      );
    });

    it('checks the range set in the same update as the submission', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, (q) => approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 }));
      await expect(
        run(pkg, async (q) => {
          const rfi = await draft(q, pkg, 600, 900);
          await updateRfi(q, rfi, {
            status: 'SUBMITTED',
            submitted_at: new Date(),
            start_m: 400,
          });
        }),
      ).rejects.toMatchObject({ code: 'RT003' });
    });
  });

  describe('DB3 / DB8 range validity and package containment', () => {
    it('accepts the whole package range 0-20000', async () => {
      const pkg = await createPackage(db.pool, ref);
      const rfi = await run(pkg, (q) => draft(q, pkg, 0, 20000));
      expect(rfi.chainage).toBe('[0,20000)');
    });

    it.each([
      [500, 500],
      [-100, 500],
    ])('refuses the malformed range [%i,%i) (23514 rfi_range_ck)', async (startM, endM) => {
      const pkg = await createPackage(db.pool, ref);
      await expect(run(pkg, (q) => draft(q, pkg, startM, endM))).rejects.toMatchObject({
        code: '23514',
        constraint: 'rfi_range_ck',
      });
    });

    it('refuses a reversed range already when computing chainage (22000)', async () => {
      // The generated column int4range(start_m, end_m) is evaluated before
      // CHECK constraints, and int4range refuses lower > upper itself.
      const pkg = await createPackage(db.pool, ref);
      const err = await run(pkg, (q) => draft(q, pkg, 600, 500)).catch((e) => e);
      expect(err).toMatchObject({ code: '22000' });
      expect(err.message).toMatch(
        /range lower bound must be less than or equal to range upper bound/,
      );
    });

    it('refuses a range outside the package (RT004), also on a DRAFT edit', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(run(pkg, (q) => draft(q, pkg, 19900, 20001))).rejects.toMatchObject({
        code: 'RT004',
      });
      const rfi = await run(pkg, (q) => draft(q, pkg, 0, 100));
      await expect(
        run(pkg, (q) => editRange(q, rfi, { startM: 0, endM: 20500 })),
      ).rejects.toMatchObject({ code: 'RT004' });
    });

    it('refuses unknown package, layer and creator (23503)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(run(pkg, (q) => draft(q, pkg, 0, 100, 999999))).rejects.toMatchObject({
        code: '23503',
      });
      await expect(
        run(pkg, (q) =>
          createRfi(q, {
            packageId: pkg,
            layerId: EMB,
            startM: 0,
            endM: 100,
            createdBy: '00000000-0000-4000-8000-000000000000',
          }),
        ),
      ).rejects.toMatchObject({ code: '23503', constraint: 'rfi_created_by_fkey' });
    });
  });

  describe('DB14 RFI number identity', () => {
    it('refuses a duplicate (package, layer, serial, revision) (23505 rfi_number_key)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const insert = (q) =>
        q.query(
          `INSERT INTO rfi (id, package_id, layer_id, serial, root_rfi_id, start_m, end_m, created_by)
           SELECT g, $1, $2, 7, g, 0, 100, $3 FROM gen_random_uuid() AS g`,
          [pkg, EMB, ref.users.contractor.id],
        );
      await run(pkg, insert);
      await expect(run(pkg, insert)).rejects.toMatchObject({
        code: '23505',
        constraint: 'rfi_number_key',
      });
    });
  });

  describe('DB16 status rules', () => {
    it('accepts every transition of §7 with version + 1 each time', async () => {
      const pkg = await createPackage(db.pool, ref);
      const { rfi } = await run(pkg, async (q) =>
        advance(q, await draft(q, pkg, 0, 500), 'APPROVED'),
      );
      expect(rfi).toMatchObject({ status: 'APPROVED', version: 4 });
    });

    it('refuses an insert that is not DRAFT version 0 (RT006)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const insert = (status, version) => (q) =>
        q.query(
          `INSERT INTO rfi (id, package_id, layer_id, serial, root_rfi_id, start_m, end_m, created_by,
                            status, version, submitted_at)
           SELECT g, $1, $2, 1, g, 0, 100, $3, $4, $5, now() FROM gen_random_uuid() AS g`,
          [pkg, EMB, ref.users.contractor.id, status, version],
        );
      await expect(run(pkg, insert('SUBMITTED', 0))).rejects.toMatchObject({ code: 'RT006' });
      await expect(run(pkg, insert('DRAFT', 3))).rejects.toMatchObject({ code: 'RT006' });
    });

    it.each([
      ['DRAFT', 'APPROVED'],
      ['DRAFT', 'INSPECTED'],
      ['SUBMITTED', 'INSPECTED'],
      ['SUBMITTED', 'DRAFT'],
      ['INSPECTED', 'REVOKED'],
      ['REJECTED', 'SUBMITTED'],
      ['APPROVED', 'INSPECTED'],
    ])('refuses %s -> %s (RT006)', async (from, to) => {
      const pkg = await createPackage(db.pool, ref);
      const fill = {
        submitted_at: new Date('2026-06-01T00:00:00Z'),
        scheduled_for: new Date('2026-06-01T00:00:00Z'),
        scheduled_by: ref.users.engineer.id,
        inspected_at: new Date('2026-06-01T00:00:00Z'),
        inspected_by: ref.users.engineer.id,
        inspection_notes: 'ok',
        decided_at: new Date('2026-06-01T00:00:00Z'),
        decided_by: ref.users.engineer.id,
        decision_reason: 'reason',
      };
      const err = await run(pkg, async (q) => {
        const { rfi } = await advance(q, await draft(q, pkg, 0, 500), from);
        await updateRfi(q, rfi, { status: to, ...fill });
      }).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT006' });
      expect(err.message).toContain(`cannot go from ${from} to ${to}`);
    });

    it('refuses an update that does not set version = OLD + 1 (RT006)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const rfi = await run(pkg, (q) => draft(q, pkg, 0, 500));
      for (const version of [0, 2, 5]) {
        await expect(
          run(pkg, (q) => updateRfi(q, rfi, { description: 'edited', version })),
        ).rejects.toMatchObject({ code: 'RT006' });
      }
      const edited = await run(pkg, (q) => updateRfi(q, rfi, { description: 'edited' }));
      expect(edited.version).toBe(1);
    });

    it('refuses a status whose §7 columns are missing (23514)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const rfi = await submit(q, await draft(q, pkg, 0, 500));
          await updateRfi(q, rfi, { status: 'SCHEDULED', scheduled_for: new Date() });
        }),
      ).rejects.toMatchObject({ code: '23514', constraint: 'rfi_scheduled_ck' });
      await expect(
        run(pkg, async (q) => {
          const { rfi } = await advance(q, await draft(q, pkg, 0, 500), 'INSPECTED');
          await updateRfi(q, rfi, {
            status: 'REJECTED',
            decided_at: new Date(),
            decided_by: ref.users.engineer.id,
            decision_reason: '  ',
          });
        }),
      ).rejects.toMatchObject({ code: '23514', constraint: 'rfi_rejected_reason_ck' });
    });
  });

  describe('DB7 writes need the package lock', () => {
    it('refuses RFI, counter and status writes without the lock (RT001)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const err = await run(pkg, (q) => draft(q, pkg, 0, 500), { lock: false }).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT001' });
      expect(err.message).toBe(`DB7: package lock (1,${pkg}) is not held by this transaction`);

      const rfi = await run(pkg, (q) => draft(q, pkg, 0, 500));
      await expect(run(pkg, (q) => submit(q, rfi), { lock: false })).rejects.toMatchObject({
        code: 'RT001',
      });
      await expect(
        run(
          pkg,
          (q) =>
            q.query('UPDATE rfi_counter SET next_serial = next_serial + 1 WHERE package_id = $1', [
              pkg,
            ]),
          {
            lock: false,
          },
        ),
      ).rejects.toMatchObject({ code: 'RT001' });
    });

    it('refuses writes holding only another package lock or the lock in shared mode', async () => {
      const pkg = await createPackage(db.pool, ref);
      const other = await createPackage(db.pool, ref);
      await expect(
        command(db.pool, { packageId: other, actorId: ref.users.engineer.id }, (q) =>
          draft(q, pkg, 0, 500),
        ),
      ).rejects.toMatchObject({ code: 'RT001' });
      await expect(
        run(
          pkg,
          async (q) => {
            await q.query('SELECT pg_advisory_xact_lock_shared(1, $1::int)', [pkg]);
            await draft(q, pkg, 0, 500);
          },
          { lock: false },
        ),
      ).rejects.toMatchObject({ code: 'RT001' });
    });

    it('accepts the same writes under the lock', async () => {
      const pkg = await createPackage(db.pool, ref);
      const rfi = await run(pkg, async (q) =>
        schedule(q, await submit(q, await draft(q, pkg, 0, 500))),
      );
      expect((await getRfi(db.pool, rfi)).status).toBe('SCHEDULED');
    });
  });

  describe('command context (RT008)', () => {
    it('refuses an RFI insert or status change without actor and clock', async () => {
      const pkg = await createPackage(db.pool, ref);
      const err = await run(pkg, (q) => draft(q, pkg, 0, 500), { context: false }).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT008' });
      expect(err.message).toMatch(/^DB17: command context roadtrack\.actor_id is not set/);

      const rfi = await run(pkg, (q) => draft(q, pkg, 0, 500));
      await expect(
        run(pkg, (q) => submit(q, rfi, { at: new Date() }), { context: false }),
      ).rejects.toMatchObject({ code: 'RT008' });
    });

    it('refuses a malformed actor or clock', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(
          pkg,
          (q) =>
            createRfi(q, {
              packageId: pkg,
              layerId: EMB,
              startM: 0,
              endM: 1,
              createdBy: ref.users.contractor.id,
            }),
          {
            actorId: 'not-a-uuid',
          },
        ),
      ).rejects.toMatchObject({ code: 'RT008' });
      await expect(
        run(pkg, (q) => draft(q, pkg, 0, 500), { at: 'yesterday-ish' }),
      ).rejects.toMatchObject({ code: 'RT008' });
    });

    it('allows a non-status update (DRAFT edit) without the context', async () => {
      const pkg = await createPackage(db.pool, ref);
      const rfi = await run(pkg, (q) => draft(q, pkg, 0, 500));
      const edited = await run(pkg, (q) => editRange(q, rfi, { startM: 100, endM: 400 }), {
        context: false,
      });
      expect(edited).toMatchObject({ start_m: 100, end_m: 400, version: 1 });
    });
  });
});
