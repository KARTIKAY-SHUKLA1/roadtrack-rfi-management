// Risk flags: DB3 insert rules (inside the revocation, inside the RFI's live
// range, on a layer above, raised at the revocation time, inserted open),
// DEC-11 pieces (risk_flag_pieces_disjoint), DB8 resolution CHECKs, DB3
// resolution rules and DB9 write-once resolution (RT011).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  advance,
  buildStack,
  command,
  coverage,
  createPackage,
  createRevision,
  flagAbove,
  raiseFlag,
  resolveFlag,
  revoke,
  rfiIn,
  seedReference,
} from '../support/facts.js';

describe.skipIf(!TEST_URL)('risk flags (DB3, DB8, DB9, DEC-11)', () => {
  let db;
  let ref;
  let EMB;
  let SUB;
  beforeAll(async () => {
    db = await createTestDatabase();
    ref = await seedReference(db.pool);
    EMB = ref.layers.EMBANKMENT.id;
    SUB = ref.layers.SUBGRADE.id;
  });
  afterAll(async () => db?.drop());

  const run = (packageId, fn, options = {}) =>
    command(db.pool, { packageId, actorId: ref.users.engineer.id, ...options }, fn);

  // EMBANKMENT A and SUBGRADE B approved on [0,1000).
  const stack = (q, pkg) =>
    buildStack(q, ref, {
      packageId: pkg,
      layers: ['EMBANKMENT', 'SUBGRADE'],
      startM: 0,
      endM: 1000,
    });

  describe('flag insert', () => {
    it('accepts a flag of exactly revocation ∩ live range on the layer above', async () => {
      const pkg = await createPackage(db.pool, ref);
      const flags = await run(pkg, async (q) => {
        const s = await stack(q, pkg);
        const v = await revoke(q, s.EMBANKMENT.segment, { startM: 200, endM: 400 });
        return flagAbove(q, v);
      });
      expect(flags.map((f) => [f.layer_id, f.start_m, f.end_m, f.resolution])).toEqual([
        [SUB, 200, 400, null],
      ]);
      expect(await coverage(db.pool, 'rt_certified', pkg, SUB)).toEqual([
        [0, 200],
        [400, 1000],
      ]);
    });

    it('accepts two disjoint pieces for one (RFI, revocation) around a revoked hole (DEC-11)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const flags = await run(pkg, async (q) => {
        const s = await stack(q, pkg);
        await revoke(q, s.SUBGRADE.segment, { startM: 300, endM: 350 }); // hole in B
        const v = await revoke(q, s.EMBANKMENT.segment, { startM: 200, endM: 400 });
        return flagAbove(q, v);
      });
      expect(flags.map((f) => [f.start_m, f.end_m])).toEqual([
        [200, 300],
        [350, 400],
      ]);
      expect(new Set(flags.map((f) => `${f.rfi_id}/${f.revocation_id}`)).size).toBe(1);
    });

    // Each case: B has a hole [300,350); A is revoked on [200,400) as v.
    const withHole = async (q, pkg) => {
      const s = await stack(q, pkg);
      await revoke(q, s.SUBGRADE.segment, { startM: 300, endM: 350 });
      const v = await revoke(q, s.EMBANKMENT.segment, { startM: 200, endM: 400 });
      return { s, v };
    };

    it('refuses one broad flag spanning the revoked hole (RT004, outside the live range)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const err = await run(pkg, async (q) => {
        const { s, v } = await withHole(q, pkg);
        await raiseFlag(q, { rfi: s.SUBGRADE.rfi, revocation: v, startM: 200, endM: 400 });
      }).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT004' });
      expect(err.message).toMatch(/lies outside the live range \{\[0,300\),\[350,1000\)\}/);
    });

    it.each([
      ['touching', [200, 250], [250, 300]],
      ['overlapping', [200, 300], [250, 300]],
      ['identical', [350, 400], [350, 400]],
    ])(
      'refuses %s pieces of one (RFI, revocation) (23P01 risk_flag_pieces_disjoint)',
      async (_n, a, b) => {
        const pkg = await createPackage(db.pool, ref);
        await expect(
          run(pkg, async (q) => {
            const { s, v } = await withHole(q, pkg);
            const rfi = s.SUBGRADE.rfi;
            await raiseFlag(q, { rfi, revocation: v, startM: a[0], endM: a[1] });
            await raiseFlag(q, { rfi, revocation: v, startM: b[0], endM: b[1] });
          }),
        ).rejects.toMatchObject({ code: '23P01', constraint: 'risk_flag_pieces_disjoint' });
      },
    );

    it('refuses a flag outside its revocation (RT004)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const s = await stack(q, pkg);
          const v = await revoke(q, s.EMBANKMENT.segment, { startM: 200, endM: 400 });
          await raiseFlag(q, { rfi: s.SUBGRADE.rfi, revocation: v, startM: 200, endM: 450 });
        }),
      ).rejects.toMatchObject({ code: 'RT004' });
    });

    it('refuses a flag on a DRAFT or REJECTED RFI (RT004, nothing live)', async () => {
      for (const to of ['DRAFT', 'REJECTED']) {
        const pkg = await createPackage(db.pool, ref);
        await expect(
          run(pkg, async (q) => {
            const s = await buildStack(q, ref, {
              packageId: pkg,
              layers: ['EMBANKMENT'],
              startM: 0,
              endM: 1000,
            });
            const { rfi } = await rfiIn(q, {
              packageId: pkg,
              layerId: SUB,
              startM: 0,
              endM: 500,
              to,
            });
            const v = await revoke(q, s.EMBANKMENT.segment, { startM: 0, endM: 100 });
            await raiseFlag(q, { rfi, revocation: v, startM: 0, endM: 100 });
          }),
        ).rejects.toMatchObject({ code: 'RT004' });
      }
    });

    it('accepts a flag on an open (SUBMITTED) RFI', async () => {
      const pkg = await createPackage(db.pool, ref);
      const flag = await run(pkg, async (q) => {
        const s = await buildStack(q, ref, {
          packageId: pkg,
          layers: ['EMBANKMENT'],
          startM: 0,
          endM: 1000,
        });
        const { rfi } = await rfiIn(q, {
          packageId: pkg,
          layerId: SUB,
          startM: 0,
          endM: 500,
          to: 'SUBMITTED',
        });
        const v = await revoke(q, s.EMBANKMENT.segment, { startM: 0, endM: 100 });
        return raiseFlag(q, { rfi, revocation: v, startM: 0, endM: 100 });
      });
      expect(flag.chainage).toBe('[0,100)');
    });

    it('refuses a flag on the same or a lower layer than the revocation (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const err = await run(pkg, async (q) => {
        const s = await stack(q, pkg);
        const v = await revoke(q, s.SUBGRADE.segment, { startM: 200, endM: 400 });
        await raiseFlag(q, { rfi: s.EMBANKMENT.rfi, revocation: v, startM: 200, endM: 400 });
      }).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT005' });
      expect(err.message).toMatch(/is not on a layer above the revoked layer/);
      // same layer: another live SUBGRADE RFI flagged for a SUBGRADE revocation
      await expect(
        run(pkg, async (q) => {
          const s = await stack(q, pkg);
          const { rfi: neighbour } = await rfiIn(q, {
            packageId: pkg,
            layerId: SUB,
            startM: 1000,
            endM: 1500,
            to: 'SUBMITTED',
          });
          const v = await revoke(q, s.SUBGRADE.segment, { startM: 600, endM: 700 });
          await raiseFlag(q, { rfi: neighbour, revocation: v, startM: 1000, endM: 1100 });
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it('refuses package/layer other than the RFI, a raised_at other than the revocation, or an inserted resolution (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const flagged = async (q, input) => {
        const s = await stack(q, pkg);
        const v = await revoke(q, s.EMBANKMENT.segment, { startM: 200, endM: 400 });
        return raiseFlag(q, {
          rfi: s.SUBGRADE.rfi,
          revocation: v,
          startM: 200,
          endM: 400,
          ...input,
        });
      };
      await expect(run(pkg, (q) => flagged(q, { layerId: EMB }))).rejects.toMatchObject({
        code: 'RT005',
      });
      await expect(
        run(pkg, (q) => flagged(q, { raisedAt: new Date('2030-01-01T00:00:00Z') })),
      ).rejects.toMatchObject({ code: 'RT005' });
      await expect(
        run(pkg, async (q) => {
          const s = await stack(q, pkg);
          const v = await revoke(q, s.EMBANKMENT.segment, { startM: 200, endM: 400 });
          await q.query(
            `INSERT INTO risk_flag (rfi_id, revocation_id, package_id, layer_id, start_m, end_m, raised_at,
                                    resolved_at, resolution, resolved_by)
             VALUES ($1, $2, $3, $4, 200, 400, $5, $5, 'SUPERSEDED', NULL)`,
            [s.SUBGRADE.rfi.id, v.id, pkg, SUB, v.revoked_at],
          );
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it('refuses an unknown revocation (23503 risk_flag_revocation_id_fkey)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const s = await stack(q, pkg);
          await raiseFlag(q, {
            rfi: s.SUBGRADE.rfi,
            revocation: '33333333-3333-4333-8333-333333333333',
            startM: 0,
            endM: 100,
            raisedAt: new Date(),
          });
        }),
      ).rejects.toMatchObject({ code: '23503', constraint: 'risk_flag_revocation_id_fkey' });
    });
  });

  describe('flag resolution', () => {
    // A revoked on [200,400) and flagged B there; returns B's flag.
    const flagged = async (q, pkg) => {
      const s = await stack(q, pkg);
      const v = await revoke(q, s.EMBANKMENT.segment, { startM: 200, endM: 400 });
      const [flag] = await flagAbove(q, v);
      return { s, v, flag };
    };

    it('accepts CLEARED once the lower layer is certified again (rework approved)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const { s, v, flag } = await run(pkg, (q) => flagged(q, pkg));
      await run(pkg, async (q) => {
        const rework = await createRevision(q, s.EMBANKMENT.rfi, {
          origin: 'REVOCATION_REWORK',
          originRevocationId: v.id,
          startM: 200,
          endM: 400,
        });
        await advance(q, rework, 'APPROVED');
      });
      const cleared = await run(pkg, (q) => resolveFlag(q, flag, { resolution: 'CLEARED' }));
      expect(cleared).toMatchObject({ resolution: 'CLEARED', resolved_by: ref.users.engineer.id });
      expect(await coverage(db.pool, 'rt_certified', pkg, SUB)).toEqual([[0, 1000]]);
    });

    it('accepts SUPERSEDED without a resolver', async () => {
      const pkg = await createPackage(db.pool, ref);
      const flag = await run(pkg, async (q) => {
        const { s, flag: f } = await flagged(q, pkg);
        // B revoked on the flagged metres: the flag has no live metre left
        await revoke(q, s.SUBGRADE.segment, { startM: 200, endM: 400 });
        return resolveFlag(q, f, { resolution: 'SUPERSEDED', by: null });
      });
      expect(flag).toMatchObject({ resolution: 'SUPERSEDED', resolved_by: null });
    });

    it('refuses CLEARED or REVOKED by someone not an assigned engineer (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      for (const user of [ref.users.contractor, ref.users.outsider]) {
        await expect(
          run(pkg, async (q) => {
            const { flag } = await flagged(q, pkg);
            await resolveFlag(q, flag, { resolution: 'CLEARED', by: user.id });
          }),
        ).rejects.toMatchObject({ code: 'RT005' });
      }
    });

    it('refuses REVOKED pointing at a revocation made for another flag (RT005)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { s, v, flag } = await flagged(q, pkg);
          expect(v.source).toBe('LAB_TEST');
          const lab = await revoke(q, s.SUBGRADE.segment, { startM: 200, endM: 300 });
          await resolveFlag(q, flag, { resolution: 'REVOKED', revocationId: lab.id });
        }),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it.each([
      ['risk_flag_cleared_ck', { resolution: 'CLEARED', note: ' ' }],
      ['risk_flag_revoked_ck', { resolution: 'REVOKED' }],
      [
        'risk_flag_resolved_order_ck',
        { resolution: 'SUPERSEDED', at: new Date('2025-01-01T00:00:00Z') },
      ],
    ])('refuses an inconsistent resolution (23514 %s)', async (constraint, input) => {
      const pkg = await createPackage(db.pool, ref);
      await expect(
        run(pkg, async (q) => {
          const { flag } = await flagged(q, pkg);
          await resolveFlag(q, flag, input);
        }),
      ).rejects.toMatchObject({ code: '23514', constraint });
    });

    it('refuses rewriting a resolution or changing flag facts (RT011)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const flag = await run(pkg, async (q) => {
        const { s, flag: f } = await flagged(q, pkg);
        await revoke(q, s.SUBGRADE.segment, { startM: 200, endM: 400 });
        return resolveFlag(q, f, { resolution: 'SUPERSEDED', by: null });
      });
      const err = await run(pkg, (q) =>
        resolveFlag(q, flag, { resolution: 'CLEARED', note: 'second thoughts' }),
      ).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT011' });
      expect(err.message).toMatch(/already resolved \(SUPERSEDED\); its resolution is write-once/);
      await expect(
        run(pkg, (q) =>
          q.query('UPDATE risk_flag SET resolution_note = $2 WHERE id = $1', [flag.id, 'x']),
        ),
      ).rejects.toMatchObject({ code: 'RT011' });

      const pkg2 = await createPackage(db.pool, ref);
      const open = await run(pkg2, async (q) => (await flagged(q, pkg2)).flag);
      const update = (set) =>
        run(pkg2, (q) => q.query(`UPDATE risk_flag SET ${set} WHERE id = $1`, [open.id]));
      await expect(update('start_m = 250')).rejects.toMatchObject({ code: 'RT011' });
      await expect(update(`raised_at = raised_at + interval '1 second'`)).rejects.toMatchObject({
        code: 'RT011',
      });
      await update('rfi_id = rfi_id'); // a no-op is not a change
    });

    it('refuses a resolution without the package lock (RT001)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const { flag } = await run(pkg, (q) => flagged(q, pkg));
      await expect(
        run(pkg, (q) => resolveFlag(q, flag, { resolution: 'SUPERSEDED', by: null }), {
          lock: false,
        }),
      ).rejects.toMatchObject({ code: 'RT001' });
    });
  });
});
