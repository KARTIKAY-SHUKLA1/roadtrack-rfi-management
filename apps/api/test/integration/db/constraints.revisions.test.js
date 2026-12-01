// Revision tree: DB13 (shape CHECKs), DB3 (child inside parent, same tree,
// revision = tree max + 1, origin vs parent status, leftover outside the
// approved part, rework inside its revocation), DB10 (siblings disjoint),
// DB11 (one revision per rejection), DB12 (one rework per revocation).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  advance,
  approvedRfi,
  command,
  createPackage,
  createRevision,
  createRfi,
  editRange,
  partApprove,
  revoke,
  rfiIn,
  seedReference,
} from '../support/facts.js';

describe.skipIf(!TEST_URL)('revision tree (DB3, DB10, DB11, DB12, DB13)', () => {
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
  const rfi = (q, pkg, to, startM = 0, endM = 500) =>
    rfiIn(q, { packageId: pkg, layerId: EMB, startM, endM, to });

  describe('valid trees', () => {
    it('numbers revisions across the whole tree and keeps serial and root', async () => {
      const pkg = await createPackage(db.pool, ref);
      const tree = await run(pkg, async (q) => {
        const { rfi: r0 } = await rfi(q, pkg, 'INSPECTED');
        const { leftovers } = await partApprove(q, r0, { startM: 200, endM: 300 });
        const [r1, r2] = leftovers;
        const { rfi: r1Rejected } = await advance(q, r1, 'REJECTED');
        const r3 = await createRevision(q, r1Rejected, { origin: 'REJECTION_REVISION' });
        const seg = (await q.query('SELECT * FROM approval_segment WHERE rfi_id = $1', [r0.id]))
          .rows[0];
        const v = await revoke(q, seg, { startM: 220, endM: 280 });
        const r4 = await createRevision(q, r0, {
          origin: 'REVOCATION_REWORK',
          originRevocationId: v.id,
          startM: 220,
          endM: 280,
        });
        return { r0, r1, r2, r3, r4 };
      });
      expect(
        Object.values(tree).map((r) => [r.revision, r.serial, r.root_rfi_id, r.chainage]),
      ).toEqual([
        [0, tree.r0.serial, tree.r0.id, '[0,500)'],
        [1, tree.r0.serial, tree.r0.id, '[0,200)'],
        [2, tree.r0.serial, tree.r0.id, '[300,500)'],
        [3, tree.r0.serial, tree.r0.id, '[0,200)'],
        [4, tree.r0.serial, tree.r0.id, '[220,280)'],
      ]);
      expect(tree.r3.parent_rfi_id).toBe(tree.r1.id);
    });

    it('lets a revision shrink inside its parent and edit its range as a DRAFT', async () => {
      const pkg = await createPackage(db.pool, ref);
      const child = await run(pkg, async (q) => {
        const { rfi: r0 } = await rfi(q, pkg, 'REJECTED');
        const r1 = await createRevision(q, r0, {
          origin: 'REJECTION_REVISION',
          startM: 100,
          endM: 400,
        });
        return editRange(q, r1, { startM: 0, endM: 450 });
      });
      expect(child.chainage).toBe('[0,450)');
    });
  });

  describe('DB13 tree shape CHECKs (23514)', () => {
    const insert = (q, pkg, fields) =>
      q.query(
        `INSERT INTO rfi (id, package_id, layer_id, serial, revision, parent_rfi_id, root_rfi_id,
                          origin, origin_revocation_id, start_m, end_m, created_by)
         VALUES (coalesce($1::uuid, gen_random_uuid()), $2, $3, 99, $4, $5, $6, $7, $8, 0, 100, $9)`,
        [
          fields.id ?? null,
          pkg,
          EMB,
          fields.revision,
          fields.parent ?? null,
          fields.root,
          fields.origin,
          fields.revocation ?? null,
          ref.users.contractor.id,
        ],
      );

    it.each([
      ['rfi_parent_origin_ck', { revision: 1, origin: 'REJECTION_REVISION' }],
      ['rfi_root_self_ck', { revision: 0, origin: 'NEW', otherRoot: true }],
      ['rfi_revision_origin_ck', { revision: 1, origin: 'NEW', self: true }],
    ])('refuses %s', async (constraint, fields) => {
      const pkg = await createPackage(db.pool, ref);
      const err = await run(pkg, async (q) => {
        const { rfi: other } = await rfi(q, pkg, 'DRAFT', 1000, 1100);
        const id = '11111111-1111-4111-8111-111111111111';
        await insert(q, pkg, {
          ...fields,
          id,
          root: fields.otherRoot ? other.id : id,
        });
      }).catch((e) => e);
      expect(err).toMatchObject({ code: '23514', constraint });
    });

    it('refuses rfi_rework_origin_ck (rework without its revocation)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { rfi: r0 } = await rfi(q, pkg, 'APPROVED');
          await createRevision(q, r0, { origin: 'REVOCATION_REWORK' });
        }),
      ).rejects.toMatchObject({ code: '23514', constraint: 'rfi_rework_origin_ck' });
    });

    it('refuses an unknown parent (23503 rfi_parent_rfi_id_fkey)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, (q) =>
          insert(q, pkg, {
            revision: 1,
            origin: 'REJECTION_REVISION',
            parent: '22222222-2222-4222-8222-222222222222',
            root: '22222222-2222-4222-8222-222222222222',
          }),
        ),
      ).rejects.toMatchObject({ code: '23503' });
    });
  });

  describe('DB3 relationships (RT005) and containment (RT004)', () => {
    it('refuses a revision number other than tree max + 1 (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      for (const revision of [2, 1 + 5]) {
        await expect(
          run(pkg, async (q) => {
            const { rfi: r0 } = await rfi(q, pkg, 'REJECTED');
            await createRevision(q, r0, { origin: 'REJECTION_REVISION', revision });
          }),
        ).rejects.toMatchObject({ code: 'RT005' });
      }
    });

    it('refuses a revision with another root, layer or serial (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { rfi: r0 } = await rfi(q, pkg, 'REJECTED');
          const other = await createRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 10 });
          await createRevision(q, r0, { origin: 'REJECTION_REVISION', rootRfiId: other.id });
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
      await expect(
        run(pkg, async (q) => {
          const { rfi: r0 } = await rfi(q, pkg, 'REJECTED');
          await q.query(
            `INSERT INTO rfi (package_id, layer_id, serial, revision, parent_rfi_id, root_rfi_id, origin,
                              start_m, end_m, created_by)
             VALUES ($1, $2, $3, 1, $4, $4, 'REJECTION_REVISION', 0, 100, $5)`,
            [pkg, ref.layers.SUBGRADE.id, r0.serial, r0.id, ref.users.contractor.id],
          );
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
      await expect(
        run(pkg, async (q) => {
          const { rfi: r0 } = await rfi(q, pkg, 'REJECTED');
          await q.query(
            `INSERT INTO rfi (package_id, layer_id, serial, revision, parent_rfi_id, root_rfi_id, origin,
                              start_m, end_m, created_by)
             VALUES ($1, $2, $3, 1, $4, $4, 'REJECTION_REVISION', 0, 100, $5)`,
            [pkg, EMB, r0.serial + 100, r0.id, ref.users.contractor.id],
          );
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it.each([
      ['REJECTION_REVISION', 'INSPECTED'],
      ['REJECTION_REVISION', 'APPROVED'],
      ['PARTIAL_LEFTOVER', 'APPROVED'],
      ['PARTIAL_LEFTOVER', 'REJECTED'],
    ])('refuses a %s of a %s parent (RT005)', async (origin, status) => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { rfi: r0 } = await rfi(q, pkg, status);
          await createRevision(q, r0, { origin, startM: 0, endM: 100 });
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it('refuses a rework whose revocation revokes another RFI (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const a = await approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 0, endM: 500 });
          const b = await approvedRfi(q, { packageId: pkg, layerId: EMB, startM: 500, endM: 900 });
          const v = await revoke(q, b.segment, { startM: 500, endM: 600 });
          await createRevision(q, a.rfi, {
            origin: 'REVOCATION_REWORK',
            originRevocationId: v.id,
            startM: 0,
            endM: 100,
          });
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it('refuses a revision outside its parent (RT004), also on a DRAFT edit', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { rfi: r0 } = await rfi(q, pkg, 'REJECTED');
          await createRevision(q, r0, { origin: 'REJECTION_REVISION', startM: 400, endM: 600 });
        }),
      ).rejects.toMatchObject({ code: 'RT004' });
      const child = await run(pkg, async (q) => {
        const { rfi: r0 } = await rfi(q, pkg, 'REJECTED', 1000, 1500);
        return createRevision(q, r0, { origin: 'REJECTION_REVISION' });
      });
      await expect(
        run(pkg, (q) => editRange(q, child, { startM: 900, endM: 1500 })),
      ).rejects.toMatchObject({ code: 'RT004' });
    });

    it('refuses a leftover overlapping the approved part (RT004)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { rfi: r0 } = await rfi(q, pkg, 'INSPECTED');
          const { rfi: parent } = await partApprove(q, r0, {
            startM: 200,
            endM: 300,
            leftovers: false,
          });
          await createRevision(q, parent, { origin: 'PARTIAL_LEFTOVER', startM: 0, endM: 250 });
        }),
      ).rejects.toMatchObject({ code: 'RT004' });
      const [left] = await run(pkg, async (q) => {
        const { rfi: r0 } = await rfi(q, pkg, 'INSPECTED', 1000, 1500);
        return (await partApprove(q, r0, { startM: 1200, endM: 1500 })).leftovers;
      });
      await expect(
        run(pkg, (q) => editRange(q, left, { startM: 1000, endM: 1300 })),
      ).rejects.toMatchObject({ code: 'RT004' });
    });

    it('refuses a rework outside its revocation (RT004), also on a DRAFT edit', async () => {
      const pkg = await createPackage(db.pool, ref);
      const setup = (q, startM) =>
        approvedRfi(q, { packageId: pkg, layerId: EMB, startM, endM: startM + 500 }).then(
          async ({ rfi: r0, segment }) => ({
            r0,
            v: await revoke(q, segment, { startM: startM + 100, endM: startM + 200 }),
          }),
        );
      await expect(
        run(pkg, async (q) => {
          const { r0, v } = await setup(q, 0);
          await createRevision(q, r0, {
            origin: 'REVOCATION_REWORK',
            originRevocationId: v.id,
            startM: 100,
            endM: 250,
          });
        }),
      ).rejects.toMatchObject({ code: 'RT004' });
      const rework = await run(pkg, async (q) => {
        const { r0, v } = await setup(q, 1000);
        return createRevision(q, r0, {
          origin: 'REVOCATION_REWORK',
          originRevocationId: v.id,
          startM: 1100,
          endM: 1200,
        });
      });
      const shrunk = await run(pkg, (q) => editRange(q, rework, { startM: 1120, endM: 1180 }));
      expect(shrunk.chainage).toBe('[1120,1180)');
      await expect(
        run(pkg, (q) => editRange(q, rework, { startM: 1050, endM: 1180 })),
      ).rejects.toMatchObject({ code: 'RT004' });
    });
  });

  describe('DB10 / DB11 / DB12 exclusion constraints (23P01)', () => {
    it('refuses overlapping siblings (rfi_siblings_disjoint)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { rfi: r0 } = await rfi(q, pkg, 'INSPECTED');
          const { rfi: parent } = await partApprove(q, r0, { startM: 200, endM: 300 });
          await createRevision(q, parent, { origin: 'PARTIAL_LEFTOVER', startM: 0, endM: 100 });
        }),
      ).rejects.toMatchObject({ code: '23P01', constraint: 'rfi_siblings_disjoint' });
    });

    it('refuses a second revision of one rejection (rfi_one_revision_per_rejection)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { rfi: r0 } = await rfi(q, pkg, 'REJECTED');
          await createRevision(q, r0, { origin: 'REJECTION_REVISION', startM: 0, endM: 200 });
          await createRevision(q, r0, { origin: 'REJECTION_REVISION', startM: 300, endM: 500 });
        }),
      ).rejects.toMatchObject({ code: '23P01', constraint: 'rfi_one_revision_per_rejection' });
    });

    it('refuses a second rework of one revocation (rfi_one_rework_per_revocation)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { rfi: r0, segment } = await approvedRfi(q, {
            packageId: pkg,
            layerId: EMB,
            startM: 0,
            endM: 500,
          });
          const v = await revoke(q, segment, { startM: 100, endM: 300 });
          const rework = { origin: 'REVOCATION_REWORK', originRevocationId: v.id };
          await createRevision(q, r0, { ...rework, startM: 100, endM: 200 });
          await createRevision(q, r0, { ...rework, startM: 200, endM: 300 });
        }),
      ).rejects.toMatchObject({ code: '23P01', constraint: 'rfi_one_rework_per_revocation' });
    });
  });
});
