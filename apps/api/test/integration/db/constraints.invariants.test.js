// DB19: package invariants at commit (I-Foundation, I-Stack -> RT007), and
// the rt_ coverage functions they are built on, checked against the
// semantics of src/domain/coverage.js (as-of, own-segment revocations,
// union before subtraction).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  advance,
  approvedRfi,
  buildStack,
  command,
  coverage,
  createPackage,
  createRevision,
  createRfi,
  flagAbove,
  insertSegment,
  invariantBreaches,
  liveRange,
  raiseFlag,
  resolveFlag,
  revoke,
  rfiIn,
  seedReference,
} from '../support/facts.js';

describe.skipIf(!TEST_URL)('package invariants (DB19) and coverage functions', () => {
  let db;
  let ref;
  let L;
  beforeAll(async () => {
    db = await createTestDatabase();
    ref = await seedReference(db.pool);
    L = Object.fromEntries(Object.entries(ref.layers).map(([code, layer]) => [code, layer.id]));
  });
  afterAll(async () => db?.drop());

  const run = (packageId, fn, options = {}) =>
    command(db.pool, { packageId, actorId: ref.users.engineer.id, ...options }, fn);
  const stack = (q, pkg, layers, startM = 0, endM = 1000) =>
    buildStack(q, ref, { packageId: pkg, layers, startM, endM });

  describe('I-Foundation: live work stands on certified ground or is flagged', () => {
    it('accepts live work over the certified layer below, and drafts anywhere', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, async (q) => {
        await stack(q, pkg, ['EMBANKMENT', 'SUBGRADE', 'GSB']);
        await rfiIn(q, { packageId: pkg, layerId: L.WMM, startM: 0, endM: 1000, to: 'INSPECTED' });
        await createRfi(q, { packageId: pkg, layerId: L.BC, startM: 5000, endM: 6000 });
      });
      expect(await invariantBreaches(db.pool, pkg)).toEqual([]);
    });

    it('refuses at commit a submission whose lower layer is not certified (RT007)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const err = await run(pkg, async (q) => {
        await stack(q, pkg, ['EMBANKMENT'], 0, 300);
        await rfiIn(q, {
          packageId: pkg,
          layerId: L.SUBGRADE,
          startM: 0,
          endM: 500,
          to: 'SUBMITTED',
        });
      }).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT007' });
      expect(err.message).toMatch(
        new RegExp(
          `^DB19: package ${pkg} breaches I-Foundation on layer ${L.SUBGRADE} \\(RFI [0-9a-f-]+\\) at \\{\\[300,500\\)\\}`,
        ),
      );
    });

    it('refuses at commit a revocation that does not flag the live work above (RT007)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, (q) => stack(q, pkg, ['EMBANKMENT', 'SUBGRADE']));
      await expect(
        run(pkg, async (q) => {
          const { rows } = await q.query(
            'SELECT * FROM approval_segment WHERE package_id = $1 AND layer_id = $2',
            [pkg, L.EMBANKMENT],
          );
          await revoke(q, rows[0], { startM: 200, endM: 400 });
        }),
      ).rejects.toMatchObject({ code: 'RT007' });
      // the same revocation with its flags commits
      await run(pkg, async (q) => {
        const { rows } = await q.query(
          'SELECT * FROM approval_segment WHERE package_id = $1 AND layer_id = $2',
          [pkg, L.EMBANKMENT],
        );
        await flagAbove(q, await revoke(q, rows[0], { startM: 200, endM: 400 }));
      });
    });

    it('requires every layer above to be flagged, not only the next one (RT007 lists both invariants)', async () => {
      const pkg = await createPackage(db.pool, ref);
      let breaches;
      const err = await run(pkg, async (q) => {
        const s = await stack(q, pkg, ['EMBANKMENT', 'SUBGRADE', 'GSB']);
        const v = await revoke(q, s.EMBANKMENT.segment, { startM: 200, endM: 400 });
        await raiseFlag(q, { rfi: s.SUBGRADE.rfi, revocation: v, startM: 200, endM: 400 });
        breaches = await invariantBreaches(q, pkg); // before commit
      }).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT007' });
      expect(breaches.map((b) => [b.invariant, b.layer_id, b.stretches])).toEqual([
        ['I-Foundation', L.GSB, [[200, 400]]],
        ['I-Stack', L.GSB, [[200, 400]]],
      ]);
    });

    it('refuses at commit clearing a flag while the layer below is not certified (RT007)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const flag = await run(pkg, async (q) => {
        const s = await stack(q, pkg, ['EMBANKMENT', 'SUBGRADE']);
        const v = await revoke(q, s.EMBANKMENT.segment, { startM: 200, endM: 400 });
        return (await flagAbove(q, v))[0];
      });
      await expect(
        run(pkg, (q) => resolveFlag(q, flag, { resolution: 'CLEARED' })),
      ).rejects.toMatchObject({ code: 'RT007' });
    });

    it('refuses a REVOKE resolution that revokes only one piece of a split flag (DEC-12 backstop)', async () => {
      // A (EMB), B (SUB) approved on [0,1000). A revoked [200,400) -> flag F on
      // B. Then B's own hole [300,350) is revoked by lab test. Resolving F by
      // REVOKE needs two pieces, [200,300) and [350,400).
      const pkg = await createPackage(db.pool, ref);
      const { s, flag } = await run(pkg, async (q) => {
        const st = await stack(q, pkg, ['EMBANKMENT', 'SUBGRADE']);
        const v = await revoke(q, st.EMBANKMENT.segment, { startM: 200, endM: 400 });
        const [f] = await flagAbove(q, v);
        await revoke(q, st.SUBGRADE.segment, { startM: 300, endM: 350 });
        return { s: st, flag: f };
      });
      const resolveBy = (pieces) =>
        run(pkg, async (q) => {
          const operationId = '55555555-5555-4555-8555-555555555555';
          let last;
          for (const [startM, endM] of pieces) {
            last = await revoke(q, s.SUBGRADE.segment, {
              startM,
              endM,
              source: 'FLAG_RESOLUTION',
              sourceFlagId: flag.id,
              operationId,
            });
          }
          await resolveFlag(q, flag, { resolution: 'REVOKED', revocationId: last.id });
        });
      await expect(resolveBy([[200, 300]])).rejects.toMatchObject({ code: 'RT007' });
      await resolveBy([
        [200, 300],
        [350, 400],
      ]);
      expect(await liveRange(db.pool, s.SUBGRADE.rfi)).toEqual([
        [0, 200],
        [400, 1000],
      ]);
    });
  });

  describe('I-Stack: certified coverage never exceeds the certified layer below', () => {
    it('is checked at commit, or immediately with SET CONSTRAINTS (RT007)', async () => {
      // A DRAFT SUBGRADE RFI is not live (no I-Foundation), but a segment on
      // it makes SUBGRADE certified over uncertified EMBANKMENT. (DB18 would
      // refuse the segment too, so the invariant check is forced first.)
      const pkg = await createPackage(db.pool, ref);
      const err = await run(pkg, async (q) => {
        const { rfi } = await rfiIn(q, {
          packageId: pkg,
          layerId: L.SUBGRADE,
          startM: 0,
          endM: 500,
          to: 'DRAFT',
        });
        await insertSegment(q, rfi);
        expect(await invariantBreaches(q, pkg)).toEqual([
          { invariant: 'I-Stack', layer_id: L.SUBGRADE, rfi_id: null, stretches: [[0, 500]] },
        ]);
        await q.query('SET CONSTRAINTS rt_95_invariants IMMEDIATE');
      }).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT007' });
      expect(err.message).toMatch(/breaches I-Stack on layer/);
    });
  });

  describe('coverage functions (domain semantics)', () => {
    const T = (day) => new Date(Date.UTC(2027, 0, day));

    it('counts facts as of T: approved_at <= T, revoked_at <= T, flags open in [raised, resolved)', async () => {
      const pkg = await createPackage(db.pool, ref);
      const s = await run(pkg, (q) => stack(q, pkg, ['EMBANKMENT', 'SUBGRADE']), { at: T(1) });
      const flag = await run(
        pkg,
        async (q) =>
          (
            await flagAbove(q, await revoke(q, s.EMBANKMENT.segment, { startM: 200, endM: 400 }))
          )[0],
        { at: T(3) },
      );
      await run(
        pkg,
        async (q) => {
          const rework = await createRevision(q, s.EMBANKMENT.rfi, {
            origin: 'REVOCATION_REWORK',
            originRevocationId: flag.revocation_id,
            startM: 200,
            endM: 400,
          });
          await advance(q, rework, 'APPROVED');
          await resolveFlag(q, flag, { resolution: 'CLEARED' });
        },
        { at: T(5) },
      );
      const at = (fn, layer, t) => coverage(db.pool, fn, pkg, L[layer], t);
      expect(await at('rt_effective_approved', 'EMBANKMENT', new Date(T(1).getTime() - 1))).toEqual(
        [],
      );
      expect(await at('rt_effective_approved', 'EMBANKMENT', T(1))).toEqual([[0, 1000]]);
      expect(await at('rt_effective_approved', 'EMBANKMENT', T(3))).toEqual([
        [0, 200],
        [400, 1000],
      ]);
      expect(await at('rt_effective_approved', 'EMBANKMENT', T(5))).toEqual([[0, 1000]]);
      // SUBGRADE stays approved throughout; the flag is open on [T3, T5)
      expect(await at('rt_effective_approved', 'SUBGRADE', T(4))).toEqual([[0, 1000]]);
      expect(await at('rt_open_risk', 'SUBGRADE', new Date(T(3).getTime() - 1))).toEqual([]);
      expect(await at('rt_open_risk', 'SUBGRADE', T(3))).toEqual([[200, 400]]);
      expect(await at('rt_certified', 'SUBGRADE', T(4))).toEqual([
        [0, 200],
        [400, 1000],
      ]);
      expect(await at('rt_open_risk', 'SUBGRADE', T(5))).toEqual([]); // resolved exactly at T5
      expect(await at('rt_certified', 'SUBGRADE', T(5))).toEqual([[0, 1000]]);
      expect(await at('rt_certified', 'SUBGRADE', 'infinity')).toEqual([[0, 1000]]);
    });

    it('subtracts a revocation only from its own segment (re-approval counts in full)', async () => {
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, async (q) => {
        const a = await approvedRfi(q, {
          packageId: pkg,
          layerId: L.EMBANKMENT,
          startM: 0,
          endM: 500,
        });
        const v = await revoke(q, a.segment, { startM: 100, endM: 300 });
        const rework = await createRevision(q, a.rfi, {
          origin: 'REVOCATION_REWORK',
          originRevocationId: v.id,
          startM: 100,
          endM: 300,
        });
        await advance(q, rework, 'APPROVED');
      });
      expect(await coverage(db.pool, 'rt_effective_approved', pkg, L.EMBANKMENT)).toEqual([
        [0, 500],
      ]);
    });

    it('takes the union of duplicate flags before subtracting (no double subtraction)', async () => {
      // §11 T7: a metre flagged twice on one layer is subtracted once.
      const pkg = await createPackage(db.pool, ref);
      await run(pkg, async (q) => {
        const s = await stack(q, pkg, ['EMBANKMENT', 'SUBGRADE', 'GSB']);
        const v1 = await revoke(q, s.EMBANKMENT.segment, { startM: 100, endM: 300 });
        const [subFlag] = await flagAbove(q, v1); // SUBGRADE [100,300) and GSB [100,300)
        const v2 = await revoke(q, s.SUBGRADE.segment, {
          startM: 100,
          endM: 300,
          source: 'FLAG_RESOLUTION',
          sourceFlagId: subFlag.id,
        });
        await flagAbove(q, v2); // GSB [100,300) again
        await resolveFlag(q, subFlag, { resolution: 'REVOKED', revocationId: v2.id });
      });
      const { rows } = await db.pool.query(
        'SELECT count(*)::int AS n FROM risk_flag WHERE package_id = $1 AND layer_id = $2 AND resolved_at IS NULL',
        [pkg, L.GSB],
      );
      expect(rows[0].n).toBe(2);
      expect(await coverage(db.pool, 'rt_open_risk', pkg, L.GSB)).toEqual([[100, 300]]);
      expect(await coverage(db.pool, 'rt_certified', pkg, L.GSB)).toEqual([
        [0, 100],
        [300, 1000],
      ]);
      expect(await invariantBreaches(db.pool, pkg)).toEqual([]);
    });

    it('rt_live_range follows the status: open -> range, approved -> segment minus revocations, else empty', async () => {
      const pkg = await createPackage(db.pool, ref);
      const rows = await run(pkg, async (q) => {
        const draft = await createRfi(q, {
          packageId: pkg,
          layerId: L.EMBANKMENT,
          startM: 0,
          endM: 100,
        });
        const open = (
          await rfiIn(q, {
            packageId: pkg,
            layerId: L.EMBANKMENT,
            startM: 100,
            endM: 200,
            to: 'SCHEDULED',
          })
        ).rfi;
        const rejected = (
          await rfiIn(q, {
            packageId: pkg,
            layerId: L.EMBANKMENT,
            startM: 200,
            endM: 300,
            to: 'REJECTED',
          })
        ).rfi;
        const a = await approvedRfi(q, {
          packageId: pkg,
          layerId: L.EMBANKMENT,
          startM: 300,
          endM: 600,
        });
        await revoke(q, a.segment, { startM: 400, endM: 450 });
        return { draft, open, rejected, approved: a.rfi };
      });
      expect(await liveRange(db.pool, rows.draft)).toEqual([]);
      expect(await liveRange(db.pool, rows.open)).toEqual([[100, 200]]);
      expect(await liveRange(db.pool, rows.rejected)).toEqual([]);
      expect(await liveRange(db.pool, rows.approved)).toEqual([
        [300, 400],
        [450, 600],
      ]);
      expect(await liveRange(db.pool, '66666666-6666-4666-8666-666666666666')).toEqual([]);
    });
  });
});
