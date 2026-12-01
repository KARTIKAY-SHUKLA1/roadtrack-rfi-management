// Approval segments: DB4 (one per RFI), DB5 (no overlap with effective
// approved coverage), DB3 (segment containment and approver) and DB18
// (RFI status consistent with its approval facts at commit).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  advance,
  approve,
  approvedRfi,
  command,
  coverage,
  createPackage,
  createRfi,
  insertSegment,
  partApprove,
  revoke,
  rfiIn,
  seedReference,
  updateRfi,
} from '../support/facts.js';

describe.skipIf(!TEST_URL)('approval segments (DB3, DB4, DB5, DB18)', () => {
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

  describe('DB4 one approval decision per RFI', () => {
    it('accepts the single segment of an approved RFI', async () => {
      const pkg = await createPackage(db.pool, ref);
      const { segment } = await run(pkg, (q) =>
        approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 }),
      );
      expect(segment).toMatchObject({ start_m: 0, end_m: 500, package_id: pkg, layer_id: EMB });
    });

    it('refuses a second segment for the same RFI (approval_segment_rfi_id_key)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { rfi, segment } = await approvedRfi(q, {
            packageId: pkg,
            layerId: EMB,
            startM: 0,
            endM: 500,
          });
          await revoke(q, segment, { startM: 0, endM: 500 }); // metres free again (DB5 passes)
          await insertSegment(q, rfi);
        }),
      ).rejects.toMatchObject({ code: '23505', constraint: 'approval_segment_rfi_id_key' });
    });
  });

  describe('DB5 a new approval never overlaps effective approved coverage', () => {
    it('accepts touching approvals and re-approval of revoked metres', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, async (q) => {
        const a = await approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 });
        await approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 500, endM: 1000 });
        await revoke(q, a.segment, { startM: 300, endM: 500 });
        await approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 300, endM: 500 });
      });
      const covered = await coverage(db.pool, 'rt_effective_approved', pkg, EMB);
      expect(covered).toEqual([[0, 1000]]);
    });

    it('refuses an approval overlapping approved metres (RT002)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, (q) => approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 }));
      const err = await run(pkg, async (q) => {
        const draft = await createRfi(q, { packageId: pkg, layerId: EMB, startM: 400, endM: 800 });
        await insertSegment(q, draft);
      }).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT002' });
      expect(err.message).toMatch(
        /^DB5: approval \[400,800\) overlaps effective approved coverage/,
      );
    });

    it('refuses an approval overlapping approved but at-risk metres (RT002)', async () => {
      const pkg = await createPackage(db.pool, ref);
      // SUBGRADE approved over EMBANKMENT, then EMBANKMENT revoked: SUBGRADE is
      // flagged (at risk) but still approved, so its metres stay taken.
      const SUB = ref.layers.SUBGRADE.id;
      await run(pkg, async (q) => {
        const a = await approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 });
        const b = await approvedRfi(q, { packageId: pkg, layerId: SUB, startM: 0, endM: 500 });
        const v = await revoke(q, a.segment, { startM: 100, endM: 200 });
        await q.query(
          `INSERT INTO risk_flag (rfi_id, revocation_id, package_id, layer_id, start_m, end_m, raised_at)
           VALUES ($1, $2, $3, $4, 100, 200, $5)`,
          [b.rfi.id, v.id, pkg, SUB, v.revoked_at],
        );
      });
      await expect(
        run(pkg, async (q) => {
          const draft = await createRfi(q, {
            packageId: pkg,
            layerId: SUB,
            startM: 100,
            endM: 200,
          });
          await insertSegment(q, draft);
        }),
      ).rejects.toMatchObject({ code: 'RT002' });
    });
  });

  describe('DB3 segment containment and approver', () => {
    it('refuses a segment outside its RFI (RT004)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { rfi } = await rfiIn(q, {
            packageId: pkg,
            layerId: EMB,
            startM: 0,
            endM: 500,
            to: 'INSPECTED',
          });
          await insertSegment(q, rfi, { startM: 0, endM: 600 });
        }),
      ).rejects.toMatchObject({ code: 'RT004' });
    });

    it('refuses a segment on another layer or package than its RFI (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const other = await createPackage(db.pool, ref);
      const make = (q) =>
        rfiIn(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500, to: 'INSPECTED' });
      await expect(
        run(pkg, async (q) => {
          const { rfi } = await make(q);
          await insertSegment(q, rfi, { layerId: ref.layers.SUBGRADE.id });
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
      // The other package's lock is held too, so DB7 passes and DB3 decides.
      await expect(
        run(pkg, async (q) => {
          await q.query('SELECT pg_advisory_xact_lock(1, $1::int)', [other]);
          const { rfi } = await make(q);
          await insertSegment(q, rfi, { packageId: other });
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it('refuses an approver who is not an engineer assigned to the package (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      for (const user of [ref.users.outsider, ref.users.contractor, ref.users.pm]) {
        await expect(
          run(pkg, async (q) => {
            const { rfi } = await rfiIn(q, {
              packageId: pkg,
              layerId: EMB,
              startM: 0,
              endM: 500,
              to: 'INSPECTED',
            });
            await approve(q, rfi, { by: user.id });
          }),
        ).rejects.toMatchObject({ code: 'RT005' });
      }
    });

    it('refuses a segment of an unknown RFI (23503) and a malformed range (23514)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, (q) =>
          q.query(
            `INSERT INTO approval_segment (rfi_id, package_id, layer_id, start_m, end_m, approved_by, approved_at)
             VALUES (gen_random_uuid(), $1, $2, 0, 100, $3, now())`,
            [pkg, EMB, ref.users.engineer.id],
          ),
        ),
      ).rejects.toMatchObject({ code: '23503', constraint: 'approval_segment_rfi_id_fkey' });
      await expect(
        run(pkg, async (q) => {
          const { rfi } = await rfiIn(q, {
            packageId: pkg,
            layerId: EMB,
            startM: 0,
            endM: 500,
            to: 'INSPECTED',
          });
          await insertSegment(q, rfi, { startM: 300, endM: 300 });
        }),
      ).rejects.toMatchObject({ code: '23514', constraint: 'approval_segment_range_ck' });
    });
  });

  describe('DB18 status consistent with approval facts at commit', () => {
    it('accepts APPROVED, PARTLY_APPROVED and REVOKED with matching facts', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, async (q) => {
        await approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 });
        const { rfi } = await rfiIn(q, {
          packageId: pkg,
          layerId: EMB,
          startM: 1000,
          endM: 2000,
          to: 'INSPECTED',
        });
        await partApprove(q, rfi, { startM: 1200, endM: 1500 });
        const c = await approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 3000, endM: 3500 });
        await revoke(q, c.segment, { startM: 3000, endM: 3500 });
      });
      const { rows } = await db.pool.query(
        'SELECT status FROM rfi WHERE package_id = $1 AND revision = 0 ORDER BY start_m',
        [pkg],
      );
      expect(rows.map((r) => r.status)).toEqual(['APPROVED', 'PARTLY_APPROVED', 'REVOKED']);
    });

    const inspected = (q, pkg) =>
      rfiIn(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500, to: 'INSPECTED' }).then(
        (r) => r.rfi,
      );
    const decided = { decided_by: null, decided_at: new Date('2026-06-01T00:00:00Z') };

    it.each([
      [
        'APPROVED without a segment',
        async (q, pkg) => {
          const rfi = await inspected(q, pkg);
          await updateRfi(q, rfi, { status: 'APPROVED', ...decided, decided_by: rfi.inspected_by });
        },
      ],
      [
        'APPROVED with a partial segment',
        async (q, pkg) => {
          const rfi = await inspected(q, pkg);
          await updateRfi(q, rfi, { status: 'APPROVED', ...decided, decided_by: rfi.inspected_by });
          await insertSegment(q, rfi, { startM: 0, endM: 300 });
        },
      ],
      [
        'APPROVED with a revocation',
        async (q, pkg) => {
          const { segment } = await approvedRfi(q, {
            packageId: pkg,
            layerId: EMB,
            startM: 0,
            endM: 500,
          });
          await revoke(q, segment, { startM: 0, endM: 100, updateStatus: false });
        },
      ],
      [
        'PARTLY_APPROVED with the whole range and no revocation',
        async (q, pkg) => {
          const rfi = await inspected(q, pkg);
          await partApprove(q, rfi, { startM: 0, endM: 500, leftovers: false });
        },
      ],
      [
        'REVOKED with approved metres left',
        async (q, pkg) => {
          const { rfi, segment } = await approvedRfi(q, {
            packageId: pkg,
            layerId: EMB,
            startM: 0,
            endM: 500,
          });
          await revoke(q, segment, { startM: 0, endM: 100, updateStatus: false });
          await updateRfi(q, rfi, { status: 'REVOKED' });
        },
      ],
      [
        'PARTLY_APPROVED with everything revoked',
        async (q, pkg) => {
          const { segment } = await approvedRfi(q, {
            packageId: pkg,
            layerId: EMB,
            startM: 0,
            endM: 500,
          });
          await revoke(q, segment, { startM: 0, endM: 200 });
          await revoke(q, segment, { startM: 200, endM: 500, updateStatus: false });
        },
      ],
      [
        'INSPECTED with a segment',
        async (q, pkg) => {
          const rfi = await inspected(q, pkg);
          await insertSegment(q, rfi);
        },
      ],
    ])('refuses %s at commit (RT009)', async (_name, act) => {
      const pkg = await createPackage(db.pool, ref);
      const err = await run(pkg, (q) => act(q, pkg)).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT009' });
      expect(err.message).toMatch(/^DB18: /);
    });

    it('checks at commit, so the status may be set before or after the segment', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, async (q) => {
        const { rfi } = await rfiIn(q, {
          packageId: pkg,
          layerId: EMB,
          startM: 0,
          endM: 500,
          to: 'INSPECTED',
        });
        await insertSegment(q, rfi); // segment first, INSPECTED momentarily inconsistent
        await updateRfi(q, rfi, {
          status: 'APPROVED',
          decided_by: ref.users.engineer.id,
          decided_at: new Date('2026-06-01T00:00:00Z'),
        });
      });
      const { rfi } = await run(pkg, async (q) => {
        const created = await createRfi(q, {
          packageId: pkg,
          layerId: EMB,
          startM: 600,
          endM: 900,
        });
        return advance(q, created, 'APPROVED');
      });
      expect(rfi.status).toBe('APPROVED');
    });
  });
});
