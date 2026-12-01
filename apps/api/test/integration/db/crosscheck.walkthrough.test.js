// ARCHITECTURE §11 worked cascade (T1-T14) and §12 as-of table, replayed in
// PostgreSQL and cross-checked with the pure domain.
//
// Every step is DECIDED by the domain on the state loaded back from the
// database (revocationImpact, supersededFlags, checkClearFlag, the rule
// pipeline) and the plan is then written through the facts.js helpers in one
// command at the step's time. After each step the database's coverage
// functions and invariant view must agree with the domain on the same facts
// and with the documented §11 row. The refusals of the walkthrough (T6
// double revocation, T11' early clear) and the DEC-12 half-done multi-piece
// REVOKE resolution must be refused by the database too.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  advance,
  command,
  createPackage,
  invariantBreaches,
  resolveFlag,
  revoke,
  rfiIn,
  seedReference,
} from '../support/facts.js';
import {
  checkClearFlag,
  checkResolveByRevoke,
  flagRevocationRanges,
  revocationImpact,
  supersededFlags,
} from '../../../src/domain/cascade.js';
import { kmDone } from '../../../src/domain/coverage.js';
import { checkInvariants } from '../../../src/domain/invariants.js';
import { RULESETS, runRules } from '../../../src/domain/rules/index.js';
import {
  applyPlanInMemory,
  dbCertifiedM,
  dbCoverage,
  domainBreachRows,
  domainCoverage,
  factsOf,
  loadState,
  maxRevisionInTree,
  probeBreaches,
  snapshot,
  writeRevocationPlan,
} from './crosscheck.support.js';

const BASE = Date.UTC(2026, 5, 1);
/** Step n of the walkthrough, one minute apart, as epoch ms and as a Date. */
const T = (n) => BASE + n * 60_000;
const at = (n) => new Date(T(n));
const r = (start, end) => ({ start, end });

/** Runs `promise` and returns the error it rejects with (fails if it resolves). */
async function refusal(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected the database to refuse the command');
}

describe.skipIf(!TEST_URL)('§11 worked cascade replayed in PostgreSQL', () => {
  let db;
  let ref;
  let L; // layer code -> id
  let pkg;
  const id = {}; // walkthrough name (G1, S_G1, F1, ...) -> database uuid
  const name = (uuid) => Object.keys(id).find((k) => id[k] === uuid) ?? uuid;

  beforeAll(async () => {
    db = await createTestDatabase();
    ref = await seedReference(db.pool);
    L = Object.fromEntries(Object.entries(ref.layers).map(([code, layer]) => [code, layer.id]));
    pkg = await createPackage(db.pool, ref, { code: 'PKG-1' });
  });
  afterAll(async () => db?.drop());

  const engineer = () => ref.users.engineer.id;
  const contractor = () => ref.users.contractor.id;
  const run = (n, fn, packageId = pkg) =>
    command(db.pool, { packageId, actorId: engineer(), at: at(n) }, fn);

  /** Submit + approve rules of the domain for a range on a layer (candidate RFI). */
  const rulesFor = (state, layerId, range, rfiId = 'candidate') => {
    const ctx = { ...state, layerId, range, rfiId };
    return [...runRules(RULESETS.submit, ctx), ...runRules(RULESETS.approve, ctx)];
  };

  /** A new RFI approved at step n, after the domain rules allow it. */
  async function approveNew(n, key, layer, start, end, packageId = pkg) {
    await run(
      n,
      async (q) => {
        const s = await loadState(q, packageId, T(n));
        expect(rulesFor(s, L[layer], r(start, end))).toEqual([]);
        const out = await rfiIn(q, {
          packageId,
          layerId: L[layer],
          startM: start,
          endM: end,
          createdBy: contractor(),
          to: 'APPROVED',
        });
        id[key] = out.rfi.id;
        id[`S_${key}`] = out.segment.id;
      },
      packageId,
    );
  }

  /** An existing draft (e.g. a rework) walked to APPROVED at step n, rules first. */
  async function approveDraft(n, key) {
    await run(n, async (q) => {
      const s = await loadState(q, pkg, T(n));
      const draft = s.rfis.find((x) => x.id === id[key]);
      expect(draft.status).toBe('DRAFT');
      expect(rulesFor(s, draft.layerId, draft.range, draft.id)).toEqual([]);
      const out = await advance(q, draft.id, 'APPROVED');
      id[`S_${key}`] = out.segment.id;
    });
  }

  /** Plans a revocation on the state loaded inside the command and writes it. */
  async function revokeStep(n, input, { reworkKey, flagKeys, check } = {}) {
    return run(n, async (q) => {
      const s = await loadState(q, pkg, T(n));
      const plan = revocationImpact({
        ...s,
        ...input,
        revocationId: `V@${n}`,
        maxRevisionInTree: maxRevisionInTree(s, input.rfiId),
      });
      check?.(plan, s);
      const out = await writeRevocationPlan(q, plan, { createdBy: contractor() });
      if (reworkKey) id[reworkKey] = out.rework.id;
      expect(out.flags).toHaveLength(flagKeys.length);
      flagKeys.forEach((k, i) => (id[k] = out.flags[i].id));
      return plan;
    });
  }

  const flagSummary = (plan) =>
    plan.flagsToRaise.map((f) => [name(f.rfiId), f.range.start, f.range.end]);

  /**
   * The cross-check after step n: for every layer, approved / risk /
   * certified ranges from the rt_ functions equal the domain's on the
   * loaded facts; certified km of GSB, WMM, DBM, BC equal the documented row;
   * both invariant views are empty.
   */
  async function crossCheck(n, row, packageId = pkg) {
    const s = await loadState(db.pool, packageId, T(n));
    for (const layer of s.layers) {
      expect(await dbCoverage(db.pool, packageId, layer.id, at(n))).toEqual(
        domainCoverage(s, layer.id),
      );
    }
    if (row) {
      const codes = ['GSB', 'WMM', 'DBM', 'BC'];
      const dbKm = [];
      for (const code of codes)
        dbKm.push((await dbCertifiedM(db.pool, packageId, L[code], at(n))) / 1000);
      const domainKm = codes.map((code) => kmDone(factsOf(s, L[code])));
      expect(dbKm).toEqual(domainKm);
      expect(dbKm).toEqual(row);
    }
    expect(await invariantBreaches(db.pool, packageId)).toEqual([]);
    expect(checkInvariants(s)).toEqual([]);
    return s;
  }

  // ------------------------------------------------------------ T1-T4
  it('T1-T4: E1, S1, G1, W1, D1 approved and B1 submitted: .500 .500 .400 0', async () => {
    await approveNew(0, 'E1', 'EMBANKMENT', 10000, 10500);
    await approveNew(0, 'S1', 'SUBGRADE', 10000, 10500);
    await approveNew(1, 'G1', 'GSB', 10000, 10500);
    await approveNew(2, 'W1', 'WMM', 10000, 10500);
    await approveNew(3, 'D1', 'DBM', 10000, 10400);
    await run(4, async (q) => {
      const s = await loadState(q, pkg, T(4));
      expect(runRules(RULESETS.submit, { ...s, layerId: L.BC, range: r(10000, 10400) })).toEqual(
        [],
      );
      const out = await rfiIn(q, {
        packageId: pkg,
        layerId: L.BC,
        startM: 10000,
        endM: 10400,
        createdBy: contractor(),
        to: 'SUBMITTED',
      });
      id.B1 = out.rfi.id;
    });
    await crossCheck(4, [0.5, 0.5, 0.4, 0]);
  });

  // ------------------------------------------------------------ T5
  it('T5: revoke G1 [10100,10300) -> F1 (W1), F2 (D1), F3 (B1): .300 .300 .200 0', async () => {
    const plan = await revokeStep(
      5,
      { rfiId: id.G1, range: r(10100, 10300) },
      {
        reworkKey: 'G1R1',
        flagKeys: ['F1', 'F2', 'F3'],
        check: (p) => {
          expect(p.rfiStatusAfter).toBe('PARTLY_APPROVED');
          expect(p.rework).toMatchObject({ revision: 1, range: r(10100, 10300) });
          expect(flagSummary(p)).toEqual([
            ['W1', 10100, 10300],
            ['D1', 10100, 10300],
            ['B1', 10100, 10300],
          ]);
        },
      },
    );
    expect(plan.kmImpactByLayer.map((x) => [x.layer, x.certifiedMAfter])).toEqual([
      ['GSB', 300],
      ['WMM', 300],
      ['DBM', 200],
      ['BC', 0],
    ]);
    await crossCheck(5, [0.3, 0.3, 0.2, 0]);
  });

  // ------------------------------------------------------------ T6
  it('T6: [10250,10450) is refused by both (ALREADY_REVOKED / 23P01 revocation_no_double)', async () => {
    const s = await loadState(db.pool, pkg, T(6));
    let domainErr;
    try {
      revocationImpact({
        ...s,
        rfiId: id.G1,
        range: r(10250, 10450),
        revocationId: 'V2x',
        maxRevisionInTree: maxRevisionInTree(s, id.G1),
      });
    } catch (err) {
      domainErr = err;
    }
    expect(domainErr?.code).toBe('ALREADY_REVOKED');
    expect(domainErr.message).toBe('GSB already revoked on 10+250 to 10+300');

    const before = await snapshot(db.pool, pkg);
    const err = await refusal(
      run(6, (q) => revoke(q, id.S_G1, { startM: 10250, endM: 10450, updateStatus: false })),
    );
    expect(err.code).toBe('23P01');
    expect(err.constraint).toBe('revocation_no_double');
    expect(await snapshot(db.pool, pkg)).toEqual(before);
  });

  it('T6: revoke [10300,10450) -> F4 (W1), F5 (D1), F6 (B1): .150 .150 .100 0', async () => {
    await revokeStep(
      6,
      { rfiId: id.G1, range: r(10300, 10450) },
      {
        reworkKey: 'G1R2',
        flagKeys: ['F4', 'F5', 'F6'],
        check: (p) => {
          expect(p.rework).toMatchObject({ revision: 2, range: r(10300, 10450) });
          expect(flagSummary(p)).toEqual([
            ['W1', 10300, 10450],
            ['D1', 10300, 10400],
            ['B1', 10300, 10400],
          ]);
        },
      },
    );
    await crossCheck(6, [0.15, 0.15, 0.1, 0]);
  });

  // ------------------------------------------------------------ T7
  it('T7: F1 resolved by REVOKE (V3 on W1) -> F7 (D1), F8 (B1): .150 .150 .100 0', async () => {
    await run(7, async (q) => {
      const s = await loadState(q, pkg, T(7));
      expect(checkResolveByRevoke({ ...s, flagId: id.F1 })).toEqual([]);
      const ranges = flagRevocationRanges({ ...s, flagId: id.F1 });
      expect(ranges).toEqual([r(10100, 10300)]);
      const plan = revocationImpact({
        ...s,
        rfiId: id.W1,
        range: ranges[0],
        revocationId: 'V3',
        maxRevisionInTree: maxRevisionInTree(s, id.W1),
        source: 'FLAG_RESOLUTION',
        sourceFlagId: id.F1,
      });
      expect(flagSummary(plan)).toEqual([
        ['D1', 10100, 10300],
        ['B1', 10100, 10300],
      ]);
      expect(plan.flagsToResolve).toEqual([
        { flagId: id.F1, resolution: 'REVOKED', resolutionRevocationId: 'V3' },
      ]);
      const out = await writeRevocationPlan(q, plan, { createdBy: contractor() });
      id.V3 = out.revocation.id;
      id.W1R1 = out.rework.id;
      [id.F7, id.F8] = out.flags.map((f) => f.id);
    });
    const s = await crossCheck(7, [0.15, 0.15, 0.1, 0]);
    expect(s.flags.find((f) => f.id === id.F1)).toMatchObject({ resolution: 'REVOKED' });
  });

  // ------------------------------------------------------------ T8
  it('T8: B1 rejected -> F3, F6, F8 superseded: .150 .150 .100 0', async () => {
    await run(8, async (q) => {
      await advance(q, id.B1, 'REJECTED');
      const s = await loadState(q, pkg, T(8));
      const gone = supersededFlags(s);
      expect([...gone].map(name).sort()).toEqual(['F3', 'F6', 'F8']);
      for (const flagId of gone)
        await resolveFlag(q, flagId, { resolution: 'SUPERSEDED', by: null });
    });
    await crossCheck(8, [0.15, 0.15, 0.1, 0]);
  });

  // ------------------------------------------------------------ T9
  it('T9: F2 resolved by REVOKE on D1 (V4), F7 superseded: .150 .150 .100 0', async () => {
    await run(9, async (q) => {
      const s = await loadState(q, pkg, T(9));
      expect(checkResolveByRevoke({ ...s, flagId: id.F2 })).toEqual([]);
      const plan = revocationImpact({
        ...s,
        rfiId: id.D1,
        range: flagRevocationRanges({ ...s, flagId: id.F2 })[0],
        revocationId: 'V4',
        maxRevisionInTree: maxRevisionInTree(s, id.D1),
        source: 'FLAG_RESOLUTION',
        sourceFlagId: id.F2,
      });
      expect(plan.flagsToRaise).toEqual([]);
      expect(plan.flagsToResolve).toEqual([
        { flagId: id.F2, resolution: 'REVOKED', resolutionRevocationId: 'V4' },
        { flagId: id.F7, resolution: 'SUPERSEDED' },
      ]);
      await writeRevocationPlan(q, plan, { createdBy: contractor() });
    });
    await crossCheck(9, [0.15, 0.15, 0.1, 0]);
  });

  // ------------------------------------------------------------ T10-T12
  it('T10: G1 rework R1 approved (re-approval): .350 .150 .100 0', async () => {
    await approveDraft(10, 'G1R1');
    await crossCheck(10, [0.35, 0.15, 0.1, 0]);
  });

  it('T11: W1 rework approved: .350 .350 .100 0', async () => {
    await approveDraft(11, 'W1R1');
    await crossCheck(11, [0.35, 0.35, 0.1, 0]);
  });

  it("T11': clearing F5 is refused by both (CLEAR_GUARD / RT007 I-Foundation at commit)", async () => {
    const s = await loadState(db.pool, pkg, T(11));
    const guard = checkClearFlag({ ...s, flagId: id.F5, note: 'Re-inspected' });
    expect(guard.map((v) => [v.code, v.message])).toEqual([
      ['CLEAR_GUARD', 'Cannot clear: WMM approval at risk on 10+300 to 10+400'],
    ]);

    // the domain's view of the cleared state and the database's, before commit
    const cleared = {
      ...s,
      flags: s.flags.map((f) =>
        f.id === id.F5 ? { ...f, resolvedAt: T(11), resolution: 'CLEARED' } : f,
      ),
    };
    const expected = domainBreachRows(cleared);
    // D1's live metres 10+300-10+400 stand on uncertified WMM and would no
    // longer be flagged; DBM would also be certified above uncertified WMM
    expect(expected).toEqual([
      { invariant: 'I-Foundation', layer_id: L.DBM, rfi_id: id.D1, stretches: [[10300, 10400]] },
      { invariant: 'I-Stack', layer_id: L.DBM, rfi_id: null, stretches: [[10300, 10400]] },
    ]);
    const clearF5 = (q) => resolveFlag(q, id.F5, { resolution: 'CLEARED', note: 'Re-inspected' });
    expect(
      await probeBreaches(db.pool, { packageId: pkg, actorId: engineer(), at: at(11) }, clearF5),
    ).toEqual(expected);

    const before = await snapshot(db.pool, pkg);
    const err = await refusal(run(11, clearF5));
    expect(err.code).toBe('RT007');
    expect(err.message).toMatch(/I-Foundation/);
    expect(await snapshot(db.pool, pkg)).toEqual(before);
  });

  it("T11': clearing F4 is refused by both (GSB not approved on 10+300 to 10+450)", async () => {
    const s = await loadState(db.pool, pkg, T(11));
    expect(
      checkClearFlag({ ...s, flagId: id.F4, note: 'Re-inspected' }).map((v) => v.message),
    ).toEqual(['Cannot clear: GSB not approved on 10+300 to 10+450']);
    const cleared = {
      ...s,
      flags: s.flags.map((f) =>
        f.id === id.F4 ? { ...f, resolvedAt: T(11), resolution: 'CLEARED' } : f,
      ),
    };
    const clearF4 = (q) => resolveFlag(q, id.F4, { resolution: 'CLEARED', note: 'Re-inspected' });
    expect(
      await probeBreaches(db.pool, { packageId: pkg, actorId: engineer(), at: at(11) }, clearF4),
    ).toEqual(domainBreachRows(cleared));
    expect(domainBreachRows(cleared).length).toBeGreaterThan(0);

    const before = await snapshot(db.pool, pkg);
    const err = await refusal(run(11, clearF4));
    expect(err.code).toBe('RT007');
    expect(await snapshot(db.pool, pkg)).toEqual(before);
  });

  it('T12: G1 rework R2 approved: .500 .350 .100 0', async () => {
    await approveDraft(12, 'G1R2');
    await crossCheck(12, [0.5, 0.35, 0.1, 0]);
  });

  // ------------------------------------------------------------ T13-T14
  it('T13: F4 cleared (GSB certified again): .500 .500 .100 0', async () => {
    await run(13, async (q) => {
      const s = await loadState(q, pkg, T(13));
      expect(checkClearFlag({ ...s, flagId: id.F4, note: '  ' }).map((v) => v.message)).toEqual([
        'An engineer note is required to clear a risk flag',
      ]);
      const note = 'GSB rework approved; WMM retested';
      expect(checkClearFlag({ ...s, flagId: id.F4, note })).toEqual([]);
      await resolveFlag(q, id.F4, { resolution: 'CLEARED', note });
    });
    await crossCheck(13, [0.5, 0.5, 0.1, 0]);
  });

  it('T14: F5 cleared (WMM certified again): .500 .500 .200 0', async () => {
    await run(14, async (q) => {
      const s = await loadState(q, pkg, T(14));
      const note = 'WMM certified; DBM retested';
      expect(checkClearFlag({ ...s, flagId: id.F5, note })).toEqual([]);
      await resolveFlag(q, id.F5, { resolution: 'CLEARED', note });
    });
    await crossCheck(14, [0.5, 0.5, 0.2, 0]);
  });

  // ------------------------------------------------------------ §12
  describe('§12 historical progress from the final facts', () => {
    it.each([
      [4, 0.5, 0.5, 0.4],
      [5, 0.3, 0.3, 0.2],
      [12, 0.5, 0.35, 0.1],
      [13, 0.5, 0.5, 0.1],
    ])('as of T%i: GSB %f, WMM %f, DBM %f (rt_certified = domain)', async (n, gsb, wmm, dbm) => {
      const final = await loadState(db.pool, pkg, T(14));
      const codes = ['GSB', 'WMM', 'DBM'];
      const dbKm = [];
      for (const code of codes)
        dbKm.push((await dbCertifiedM(db.pool, pkg, L[code], at(n))) / 1000);
      expect(dbKm).toEqual(codes.map((code) => kmDone(factsOf(final, L[code], T(n)))));
      expect(dbKm).toEqual([gsb, wmm, dbm]);
    });

    it('every §11 row is reproduced as of its step, on every layer, by both sides', async () => {
      const rows = {
        4: [0.5, 0.5, 0.4, 0],
        5: [0.3, 0.3, 0.2, 0],
        6: [0.15, 0.15, 0.1, 0],
        7: [0.15, 0.15, 0.1, 0],
        8: [0.15, 0.15, 0.1, 0],
        9: [0.15, 0.15, 0.1, 0],
        10: [0.35, 0.15, 0.1, 0],
        11: [0.35, 0.35, 0.1, 0],
        12: [0.5, 0.35, 0.1, 0],
        13: [0.5, 0.5, 0.1, 0],
        14: [0.5, 0.5, 0.2, 0],
      };
      const final = await loadState(db.pool, pkg, T(14));
      for (const [n, row] of Object.entries(rows)) {
        for (const layer of final.layers) {
          expect(await dbCoverage(db.pool, pkg, layer.id, at(Number(n)))).toEqual(
            domainCoverage(final, layer.id, T(Number(n))),
          );
        }
        const dbKm = [];
        for (const code of ['GSB', 'WMM', 'DBM', 'BC']) {
          dbKm.push((await dbCertifiedM(db.pool, pkg, L[code], at(Number(n)))) / 1000);
        }
        expect(dbKm).toEqual(row);
      }
    });

    it('the revocation history is intact: four revocations, never edited', async () => {
      const final = await loadState(db.pool, pkg, T(14));
      expect(
        final.revocations.map((v) => [name(v.segmentId), v.range.start, v.range.end, v.source]),
      ).toEqual([
        ['S_G1', 10100, 10300, 'LAB_TEST'],
        ['S_G1', 10300, 10450, 'LAB_TEST'],
        ['S_W1', 10100, 10300, 'FLAG_RESOLUTION'],
        ['S_D1', 10100, 10300, 'FLAG_RESOLUTION'],
      ]);
      expect(
        final.flags.map((f) => [name(f.id), f.resolution]).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
      ).toEqual([
        ['F1', 'REVOKED'],
        ['F2', 'REVOKED'],
        ['F3', 'SUPERSEDED'],
        ['F4', 'CLEARED'],
        ['F5', 'CLEARED'],
        ['F6', 'SUPERSEDED'],
        ['F7', 'SUPERSEDED'],
        ['F8', 'SUPERSEDED'],
      ]);
    });
  });

  // ------------------------------------------------------------ DEC-12
  describe('DEC-12: a multi-piece REVOKE resolution', () => {
    // Package PKG-2: E [0,1000) and S [0,1000) approved; revoking E [300,600)
    // flags S on [300,600); a lab-test revocation of S [400,500) then makes a
    // hole inside the flag, so resolving the flag by REVOKE needs two pieces.
    let pkg2;
    let flagId;
    let ranges;

    beforeAll(async () => {
      pkg2 = await createPackage(db.pool, ref, { code: 'PKG-2' });
    });

    const run2 = (n, fn) => run(n, fn, pkg2);
    const plan = (s, input, n) =>
      revocationImpact({
        ...s,
        ...input,
        revocationId: `V@${n}`,
        maxRevisionInTree: maxRevisionInTree(s, input.rfiId),
      });

    it('sets up a flag with a revoked hole inside it', async () => {
      await approveNew(20, 'E', 'EMBANKMENT', 0, 1000, pkg2);
      await approveNew(20, 'S', 'SUBGRADE', 0, 1000, pkg2);
      await run2(21, async (q) => {
        const s = await loadState(q, pkg2, T(21));
        const p = plan(s, { rfiId: id.E, range: r(300, 600) }, 21);
        expect(flagSummary(p)).toEqual([['S', 300, 600]]);
        const out = await writeRevocationPlan(q, p, { createdBy: contractor() });
        flagId = out.flags[0].id;
      });
      await run2(22, async (q) => {
        const s = await loadState(q, pkg2, T(22));
        const p = plan(s, { rfiId: id.S, range: r(400, 500) }, 22);
        expect(p.flagsToResolve).toEqual([]); // the flag is still partly live (DEC-14)
        await writeRevocationPlan(q, p, { createdBy: contractor() });
      });
      const s = await crossCheck(22, null, pkg2);
      expect(checkResolveByRevoke({ ...s, flagId })).toEqual([]);
      ranges = flagRevocationRanges({ ...s, flagId });
      expect(ranges).toEqual([r(300, 400), r(500, 600)]);
    });

    it('refuses at commit (RT007 I-Foundation) the source flag resolved after one piece only', async () => {
      const s = await loadState(db.pool, pkg2, T(23));
      const p1 = plan(
        s,
        { rfiId: id.S, range: ranges[0], source: 'FLAG_RESOLUTION', sourceFlagId: flagId },
        23,
      );
      expect(p1.flagsToResolve).toEqual([
        { flagId, resolution: 'REVOKED', resolutionRevocationId: 'V@23' },
      ]);
      const halfDone = applyPlanInMemory(s, p1);
      const expected = domainBreachRows(halfDone);
      // S stays approved on 10+500-10+600 over revoked Embankment, unflagged
      expect(expected).toEqual([
        { invariant: 'I-Foundation', layer_id: L.SUBGRADE, rfi_id: id.S, stretches: [[500, 600]] },
        { invariant: 'I-Stack', layer_id: L.SUBGRADE, rfi_id: null, stretches: [[500, 600]] },
      ]);
      const write = (q) => writeRevocationPlan(q, p1, { createdBy: contractor() });
      expect(
        await probeBreaches(db.pool, { packageId: pkg2, actorId: engineer(), at: at(23) }, write),
      ).toEqual(expected);

      const before = await snapshot(db.pool, pkg2);
      const err = await refusal(run2(23, write));
      expect(err.code).toBe('RT007');
      expect(err.message).toMatch(/I-Foundation/);
      expect(await snapshot(db.pool, pkg2)).toEqual(before);
    });

    it('accepts both pieces revoked in one command, the flag resolved after the last', async () => {
      const operationId = '00000000-0000-4000-8000-000000000012';
      let memory;
      await run2(23, async (q) => {
        const s0 = await loadState(q, pkg2, T(23));
        const p1 = plan(
          s0,
          { rfiId: id.S, range: ranges[0], source: 'FLAG_RESOLUTION', sourceFlagId: flagId },
          23,
        );
        await writeRevocationPlan(q, p1, {
          createdBy: contractor(),
          resolveSource: false,
          operationId,
        });
        memory = applyPlanInMemory(s0, p1, { resolveSource: false, tag: 'p1' });
        const s1 = await loadState(q, pkg2, T(23));
        const p2 = plan(
          s1,
          { rfiId: id.S, range: ranges[1], source: 'FLAG_RESOLUTION', sourceFlagId: flagId },
          24,
        );
        expect(p2.flagsToResolve).toEqual([
          { flagId, resolution: 'REVOKED', resolutionRevocationId: 'V@24' },
        ]);
        memory = applyPlanInMemory(memory, p2, { tag: 'p2' });
        await writeRevocationPlan(q, p2, { createdBy: contractor(), operationId });
      });
      expect(checkInvariants(memory)).toEqual([]);
      const s = await crossCheck(23, null, pkg2);
      expect(s.flags.find((f) => f.id === flagId).resolution).toBe('REVOKED');
      expect(s.rfis.find((x) => x.id === id.S).status).toBe('PARTLY_APPROVED');
      // certified: E and S both [0,300) + [600,1000)
      for (const layer of ['EMBANKMENT', 'SUBGRADE']) {
        expect(await dbCertifiedM(db.pool, pkg2, L[layer], at(23))).toBe(700);
        expect(kmDone(factsOf(s, L[layer]))).toBe(0.7);
      }
    });
  });
});
