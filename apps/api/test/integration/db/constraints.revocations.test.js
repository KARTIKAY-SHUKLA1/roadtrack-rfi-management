// Revocations (Variant B): DB2 (no metre revoked twice), DB3 (inside the
// segment, same package/layer, not before the approval, assigned engineer,
// FLAG_RESOLUTION source rules), DB8 (source CHECKs) and DB18 after a
// revocation.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  approvedRfi,
  buildStack,
  command,
  coverage,
  createPackage,
  flagAbove,
  getRfi,
  resolveFlag,
  revoke,
  seedReference,
} from '../support/facts.js';

describe.skipIf(!TEST_URL)('revocations (DB2, DB3, DB8, DB18)', () => {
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
  const approved = (q, pkg, startM = 0, endM = 1000) =>
    approvedRfi(q, { packageId: pkg, layerId: EMB, startM, endM });

  describe('valid revocations', () => {
    it('revokes part, then the rest, moving the RFI to PARTLY_APPROVED then REVOKED', async () => {
      const pkg = await createPackage(db.pool, ref);
      const { rfi, segment } = await run(pkg, (q) => approved(q, pkg));
      await run(pkg, (q) => revoke(q, segment, { startM: 200, endM: 400 }));
      expect((await getRfi(db.pool, rfi)).status).toBe('PARTLY_APPROVED');
      expect(await coverage(db.pool, 'rt_effective_approved', pkg, EMB)).toEqual([
        [0, 200],
        [400, 1000],
      ]);
      // touching revocations of one segment are fine
      await run(pkg, async (q) => {
        await revoke(q, segment, { startM: 0, endM: 200 });
        await revoke(q, segment, { startM: 400, endM: 1000 });
      });
      expect((await getRfi(db.pool, rfi)).status).toBe('REVOKED');
      expect(await coverage(db.pool, 'rt_effective_approved', pkg, EMB)).toEqual([]);
    });
  });

  describe('DB2 no metre of an approval is revoked twice', () => {
    it('refuses an overlapping revocation of the same segment (23P01 revocation_no_double)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const { segment } = await run(pkg, (q) => approved(q, pkg));
      await run(pkg, (q) => revoke(q, segment, { startM: 100, endM: 300 }));
      await expect(
        run(pkg, (q) => revoke(q, segment, { startM: 250, endM: 450 })),
      ).rejects.toMatchObject({ code: '23P01', constraint: 'revocation_no_double' });
      await expect(
        run(pkg, (q) => revoke(q, segment, { startM: 100, endM: 300 })),
      ).rejects.toMatchObject({ code: '23P01', constraint: 'revocation_no_double' });
    });
  });

  describe('DB3 revocation containment and relationships', () => {
    it('refuses a revocation outside its segment (RT004)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const { segment } = await run(pkg, (q) => approved(q, pkg, 0, 500));
      const err = await run(pkg, (q) => revoke(q, segment, { startM: 400, endM: 600 })).catch(
        (e) => e,
      );
      expect(err).toMatchObject({ code: 'RT004' });
      expect(err.message).toBe(
        'DB3: revocation [400,600) lies outside its approval segment [0,500)',
      );
    });

    it('refuses another layer or package than the segment (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const other = await createPackage(db.pool, ref);
      const { segment } = await run(pkg, (q) => approved(q, pkg));
      await expect(
        run(pkg, (q) =>
          revoke(q, segment, { startM: 0, endM: 100, layerId: ref.layers.SUBGRADE.id }),
        ),
      ).rejects.toMatchObject({ code: 'RT005' });
      await expect(
        run(pkg, async (q) => {
          await q.query('SELECT pg_advisory_xact_lock(1, $1::int)', [other]);
          await revoke(q, segment, { startM: 0, endM: 100, packageId: other });
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it('refuses a revocation dated before the approval (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const { segment } = await run(pkg, (q) => approved(q, pkg));
      await expect(
        run(pkg, (q) =>
          revoke(q, segment, {
            startM: 0,
            endM: 100,
            at: new Date(segment.approved_at.getTime() - 1),
          }),
        ),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it('refuses a revoker who is not an engineer assigned to the package (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const { segment } = await run(pkg, (q) => approved(q, pkg));
      for (const user of [ref.users.outsider, ref.users.contractor, ref.users.admin]) {
        await expect(
          run(pkg, (q) => revoke(q, segment, { startM: 0, endM: 100, by: user.id })),
        ).rejects.toMatchObject({ code: 'RT005' });
      }
    });

    it('refuses an unknown segment (23503 revocation_approval_segment_id_fkey)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, (q) =>
          q.query(
            `INSERT INTO revocation (approval_segment_id, operation_id, package_id, layer_id, start_m, end_m,
                                     source, reason, lab_test_ref, revoked_by, revoked_at)
             VALUES (gen_random_uuid(), gen_random_uuid(), $1, $2, 0, 100, 'LAB_TEST', 'r', 'L1', $3, now())`,
            [pkg, EMB, ref.users.engineer.id],
          ),
        ),
      ).rejects.toMatchObject({ code: '23503', constraint: 'revocation_approval_segment_id_fkey' });
    });
  });

  describe('DB8 revocation CHECKs (23514)', () => {
    it.each([
      ['revocation_lab_ref_ck', { labTestRef: ' ' }],
      ['revocation_source_flag_ck', { source: 'FLAG_RESOLUTION' }],
      ['revocation_reason_ck', { reason: '' }],
      ['revocation_range_ck', { startM: 100, endM: 100 }],
    ])('refuses %s', async (constraint, input) => {
      const pkg = await createPackage(db.pool, ref);
      const { segment } = await run(pkg, (q) => approved(q, pkg));
      await expect(
        run(pkg, (q) => revoke(q, segment, { startM: 0, endM: 100, ...input })),
      ).rejects.toMatchObject({ code: '23514', constraint });
    });
  });

  describe('FLAG_RESOLUTION revocations', () => {
    // EMBANKMENT and SUBGRADE approved on [0,1000); EMBANKMENT revoked on
    // [200,600) flags SUBGRADE there. The SUBGRADE flag is then resolved by
    // revoking the flagged SUBGRADE metres.
    const setup = async (q, pkg) => {
      const stack = await buildStack(q, ref, {
        packageId: pkg,
        layers: ['EMBANKMENT', 'SUBGRADE'],
        startM: 0,
        endM: 1000,
      });
      const v = await revoke(q, stack.EMBANKMENT.segment, { startM: 200, endM: 600 });
      const [flag] = await flagAbove(q, v);
      return { stack, flag };
    };

    it('accepts a revocation inside the open source flag, then resolves the flag', async () => {
      const pkg = await createPackage(db.pool, ref);
      const flag = await run(pkg, async (q) => {
        const { stack, flag: f } = await setup(q, pkg);
        const v = await revoke(q, stack.SUBGRADE.segment, {
          startM: 200,
          endM: 600,
          source: 'FLAG_RESOLUTION',
          sourceFlagId: f.id,
        });
        return resolveFlag(q, f, { resolution: 'REVOKED', revocationId: v.id });
      });
      expect(flag).toMatchObject({ resolution: 'REVOKED', start_m: 200, end_m: 600 });
    });

    it('refuses a revocation outside its source flag (RT004)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { stack, flag } = await setup(q, pkg);
          await revoke(q, stack.SUBGRADE.segment, {
            startM: 100,
            endM: 600,
            source: 'FLAG_RESOLUTION',
            sourceFlagId: flag.id,
          });
        }),
      ).rejects.toMatchObject({ code: 'RT004' });
    });

    it('refuses a source flag that is resolved or belongs to another RFI (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { stack, flag } = await setup(q, pkg);
          await resolveFlag(q, flag, { resolution: 'SUPERSEDED', by: null });
          await revoke(q, stack.SUBGRADE.segment, {
            startM: 200,
            endM: 600,
            source: 'FLAG_RESOLUTION',
            sourceFlagId: flag.id,
          });
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
      await expect(
        run(pkg, async (q) => {
          const { stack, flag } = await setup(q, pkg);
          // the flag is on the SUBGRADE RFI; revoking the EMBANKMENT RFI
          // "for" it is refused
          await revoke(q, stack.EMBANKMENT.segment, {
            startM: 700,
            endM: 800,
            source: 'FLAG_RESOLUTION',
            sourceFlagId: flag.id,
          });
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
    });
  });

  describe('DB18 after a revocation', () => {
    it('refuses a revocation that leaves the RFI APPROVED (RT009)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { segment } = await approved(q, pkg);
          await revoke(q, segment, { startM: 0, endM: 100, updateStatus: false });
        }),
      ).rejects.toMatchObject({ code: 'RT009' });
    });
  });
});
