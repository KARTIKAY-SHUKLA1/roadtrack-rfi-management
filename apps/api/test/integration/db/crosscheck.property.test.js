// Property-based cross-check of PostgreSQL against the pure domain.
//
// fast-check generates random histories on one package using three layers
// (Embankment, Subgrade, GSB) over a short stretch [0, 120) so ranges
// collide often. Each step is one command at a fresh instant:
//
// * VALID operations are decided by the domain on the state loaded back from
//   the database (rule pipeline, revocationImpact plans with flags, rework
//   and supersede, clears allowed by checkClearFlag, REVOKE resolutions,
//   rejections with supersede) and written through facts.js. The database
//   must accept every one.
// * PROBE writes are random and often invalid: an approval on an upper layer
//   over uncertified ground, a submission over approved coverage, a flag
//   clear (often one the clear guard refuses), a bare revocation (often
//   overlapping an earlier one). The domain verdict is computed by applying
//   the write to the in-memory state (checkInvariants, plus the overlap rule
//   the database backs with DB1/DB5/DB6). The database must refuse exactly
//   when the domain says the result breaks an invariant or that rule, with
//   the matching SQLSTATE, and a refused write must leave the database
//   unchanged. For RT007 the breach rows of rt_package_invariant_breaches
//   (read before commit, then rolled back) must equal the domain's.
//
// After every step: approved, risk and certified ranges of each layer from
// the rt_ functions equal the domain's on the loaded facts, and both
// invariant checkers are empty. At the end of a run every earlier step is
// replayed as of its instant from the final facts.
//
// Size: CROSSCHECK_RUNS (default 10) runs of 20-35 steps. Reproduce a
// failure with CROSSCHECK_SEED=<seed printed by fast-check>; runs end on the
// first failure (no shrinking: every run needs the database).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { intersect, normalize, subtract } from '@roadtrack/shared';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  advance,
  command,
  createPackage,
  createRfi,
  invariantBreaches,
  resolveFlag,
  revoke,
  rfiIn,
  seedReference,
  updateRfi,
} from '../support/facts.js';
import {
  checkClearFlag,
  checkResolveByRevoke,
  flagRevocationRanges,
  indexState,
  isOpenAt,
  liveRangeOf,
  revocationImpact,
  supersededFlags,
} from '../../../src/domain/cascade.js';
import { certified, effectiveApproved } from '../../../src/domain/coverage.js';
import { checkInvariants } from '../../../src/domain/invariants.js';
import { RULESETS, noOverlapOnLayer, runRules } from '../../../src/domain/rules/index.js';
import {
  dbCoverage,
  domainBreachRows,
  domainCoverage,
  factsOf,
  loadState,
  maxRevisionInTree,
  probeBreaches,
  snapshot,
  sortBreaches,
  writeRevocationPlan,
} from './crosscheck.support.js';

const U = 120; // metres
const ACTIVE = ['EMBANKMENT', 'SUBGRADE', 'GSB'];
const OPEN = ['SUBMITTED', 'SCHEDULED', 'INSPECTED'];
const NUM_RUNS = Number(process.env.CROSSCHECK_RUNS ?? 10);
const SEED = process.env.CROSSCHECK_SEED;
const BASE = Date.UTC(2026, 6, 1);
const r = (start, end) => ({ start, end });

// `wild` (any range instead of free ground) for one valid RFI in five and
// for half of the probes.
const newRfiOp = (kind, layers = { min: 0, max: 2 }) =>
  fc.record({
    kind: fc.constant(kind),
    layer: fc.integer(layers),
    start: fc.integer({ min: 0, max: U - 1 }),
    len: fc.integer({ min: 1, max: 70 }),
    wild: kind.startsWith('probe') ? fc.boolean() : fc.nat(4).map((n) => n === 0),
    a: fc.nat(),
    b: fc.nat(),
  });
const pickOp = (kind) =>
  fc.record({
    kind: fc.constant(kind),
    pick: fc.nat(),
    a: fc.nat(),
    b: fc.nat(),
    low: fc.boolean(),
  });

const opArb = fc.oneof(
  // valid operations, decided by the domain
  { arbitrary: newRfiOp('approve'), weight: 8 },
  { arbitrary: newRfiOp('submit'), weight: 2 },
  { arbitrary: newRfiOp('draft'), weight: 1 },
  { arbitrary: pickOp('approveDraft'), weight: 6 },
  { arbitrary: pickOp('revoke'), weight: 4 },
  { arbitrary: pickOp('clear'), weight: 5 },
  { arbitrary: pickOp('flagRevoke'), weight: 2 },
  { arbitrary: pickOp('reject'), weight: 1 },
  // probe writes, often invalid
  { arbitrary: newRfiOp('probeApprove', { min: 1, max: 2 }), weight: 2 },
  { arbitrary: newRfiOp('probeSubmit'), weight: 2 },
  { arbitrary: pickOp('probeClear'), weight: 2 },
  { arbitrary: pickOp('probeRevoke'), weight: 2 },
);

// Each run starts with a stack of `layers` layers approved over [start, end),
// so revocations below live work (and the whole cascade) are frequent.
const baseArb = fc.record({
  layers: fc.integer({ min: 0, max: 3 }),
  start: fc.integer({ min: 0, max: 40 }),
  end: fc.integer({ min: 60, max: U }),
});

const stats = {
  runs: 0,
  steps: 0,
  valid: {},
  probes: { accepted: 0, refused: {} },
  flagsRaised: 0,
  flagsSuperseded: 0,
  skipped: {},
  guardRefusedClearAccepted: 0,
};
const count = (bag, key) => (bag[key] = (bag[key] ?? 0) + 1);

describe.skipIf(!TEST_URL)('PostgreSQL agrees with the domain on random histories', () => {
  let db;
  let ref;
  let LID; // active layer index -> layer id
  let clock = 0;
  const tick = () => new Date(BASE + ++clock * 1000);

  beforeAll(async () => {
    db = await createTestDatabase();
    ref = await seedReference(db.pool);
    LID = ACTIVE.map((code) => ref.layers[code].id);
  });
  afterAll(async () => db?.drop());

  const contractor = () => ref.users.contractor.id;
  const run = (pkg, t, fn) =>
    command(db.pool, { packageId: pkg, actorId: ref.users.engineer.id, at: t }, fn);

  /** Runs a write the domain says is valid; a refusal is a disagreement. */
  async function mustAccept(pkg, t, op, fn) {
    try {
      return await run(pkg, t, fn);
    } catch (err) {
      throw new Error(
        `DISAGREEMENT: the database refused a domain-valid ${op.kind} (${JSON.stringify(op)}): ` +
          `${err.code} ${err.message}`,
        { cause: err },
      );
    }
  }

  const live = (s, x) => liveRangeOf(x, s, indexState(s).segmentByRfi);
  const openFlags = (s) => s.flags.filter((f) => isOpenAt(f, s.asOf));
  const candidate = (s, layerId, range, status) => ({
    id: 'probe-rfi',
    packageId: s.pkg.id,
    layerId,
    serial: 9999,
    revision: 0,
    parentId: null,
    rootId: 'probe-rfi',
    origin: 'NEW',
    originRevocationId: null,
    status,
    range,
    companyId: 0,
    version: 0,
  });

  /**
   * Layer and range for a new RFI. Usually free ground: certified below and
   * neither approved nor open on its own layer, on the requested layer or,
   * when that has none, the nearest layer below that has some (so stacks
   * actually form). `wild` ones keep the requested layer and any range (the
   * rules then often refuse them).
   * @returns {{ layerId: number, range: { start: number, end: number } }}
   */
  function newPlace(s, op) {
    const wild = { layerId: LID[op.layer], range: r(op.start, Math.min(op.start + op.len, U)) };
    if (op.wild) return wild;
    for (let i = op.layer; i >= 0; i -= 1) {
      const layerId = LID[i];
      const below = i > 0 ? certified(factsOf(s, LID[i - 1])) : [r(0, U)];
      const taken = [
        ...effectiveApproved(factsOf(s, layerId)),
        ...s.rfis
          .filter((x) => x.layerId === layerId && OPEN.includes(x.status))
          .map((x) => x.range),
      ];
      const ground = subtract(below, normalize(taken));
      if (ground.length) {
        const piece = ground[op.a % ground.length];
        const start = piece.start + (op.a % (piece.end - piece.start));
        return { layerId, range: r(start, start + 1 + (op.b % (piece.end - start))) };
      }
    }
    return wild;
  }

  // ------------------------------------------------------------ valid steps

  async function validStep(pkg, t, s, op) {
    const asOf = t.getTime();
    if (op.kind === 'approve' || op.kind === 'submit' || op.kind === 'draft') {
      const { layerId, range } = newPlace(s, op);
      const input = {
        packageId: pkg,
        layerId,
        startM: range.start,
        endM: range.end,
        createdBy: contractor(),
      };
      if (op.kind === 'draft') {
        await mustAccept(pkg, t, op, (q) => createRfi(q, input));
        return 'draft';
      }
      const ctx = { ...s, layerId, range, rfiId: 'candidate' };
      if (runRules(RULESETS.submit, ctx).length) return null;
      if (op.kind === 'submit') {
        await mustAccept(pkg, t, op, (q) => rfiIn(q, { ...input, to: 'SUBMITTED' }));
        return 'submit';
      }
      if (runRules(RULESETS.approve, ctx).length) return null;
      await mustAccept(pkg, t, op, (q) => rfiIn(q, { ...input, to: 'APPROVED' }));
      return 'approve';
    }

    if (op.kind === 'approveDraft') {
      const drafts = s.rfis.filter((x) => x.status === 'DRAFT');
      const rework = drafts.filter((x) => x.origin === 'REVOCATION_REWORK');
      // `low`: the rework of the lowest layer first (re-certifies the ground)
      const lowestRework = rework.filter(
        (x) => LID.indexOf(x.layerId) === Math.min(...rework.map((y) => LID.indexOf(y.layerId))),
      );
      const pool = op.low && rework.length ? lowestRework : drafts;
      if (!pool.length) return null;
      const draft = pool[op.pick % pool.length];
      const ctx = { ...s, layerId: draft.layerId, range: draft.range, rfiId: draft.id };
      if (runRules(RULESETS.submit, ctx).length || runRules(RULESETS.approve, ctx).length) {
        return null;
      }
      await mustAccept(pkg, t, op, (q) => advance(q, draft.id, 'APPROVED'));
      return 'approveDraft';
    }

    if (op.kind === 'revoke' || op.kind === 'flagRevoke') {
      let target;
      let range;
      let extra = {};
      if (op.kind === 'revoke') {
        const targets = s.rfis.filter(
          (x) => (x.status === 'APPROVED' || x.status === 'PARTLY_APPROVED') && live(s, x).length,
        );
        if (!targets.length) return null;
        // half of the revocations hit the lowest approved layer, under live
        // work above when there is some, so the cascade has work to do
        const rank = (x) => LID.indexOf(x.layerId);
        const lowest = Math.min(...targets.map(rank));
        const pool = op.low ? targets.filter((x) => rank(x) === lowest) : targets;
        target = pool[op.pick % pool.length];
        const liveAbove = normalize(
          s.rfis.filter((x) => rank(x) > rank(target)).flatMap((x) => live(s, x)),
        );
        const under = intersect(live(s, target), liveAbove);
        const pieces = op.low && under.length ? under : live(s, target);
        const piece = pieces[op.a % pieces.length];
        const start = piece.start + (op.a % (piece.end - piece.start));
        range = r(start, start + 1 + (op.b % (piece.end - start)));
      } else {
        const open = openFlags(s);
        if (!open.length) return null;
        const f = open[op.pick % open.length];
        if (checkResolveByRevoke({ ...s, flagId: f.id }).length) return null;
        const ranges = flagRevocationRanges({ ...s, flagId: f.id });
        if (ranges.length !== 1) return null; // DEC-12: covered by the walkthrough test
        target = s.rfis.find((x) => x.id === f.rfiId);
        range = ranges[0];
        extra = { source: 'FLAG_RESOLUTION', sourceFlagId: f.id };
      }
      await mustAccept(pkg, t, op, async (q) => {
        // re-plan on the state the command sees (identical: one writer)
        const inside = await loadState(q, pkg, asOf);
        const plan = revocationImpact({
          ...inside,
          rfiId: target.id,
          range,
          revocationId: `V@${asOf}`,
          maxRevisionInTree: maxRevisionInTree(inside, target.id),
          ...extra,
        });
        await writeRevocationPlan(q, plan, { createdBy: contractor() });
        stats.flagsRaised += plan.flagsToRaise.length;
        stats.flagsSuperseded += plan.flagsToResolve.filter(
          (x) => x.resolution === 'SUPERSEDED',
        ).length;
      });
      return op.kind;
    }

    if (op.kind === 'clear') {
      const open = openFlags(s);
      if (!open.length) return null;
      const order = open.map((_, i) => open[(op.pick + i) % open.length]);
      const f = order.find(
        (x) => checkClearFlag({ ...s, flagId: x.id, note: 'retested' }).length === 0,
      );
      if (!f) return null;
      await mustAccept(pkg, t, op, (q) =>
        resolveFlag(q, f.id, { resolution: 'CLEARED', note: 'retested' }),
      );
      return 'clear';
    }

    if (op.kind === 'reject') {
      const openRfis = s.rfis.filter((x) => OPEN.includes(x.status));
      if (!openRfis.length) return null;
      const target = openRfis[op.pick % openRfis.length];
      await mustAccept(pkg, t, op, async (q) => {
        await advance(q, target.id, 'REJECTED');
        const after = await loadState(q, pkg, asOf);
        const gone = supersededFlags(after);
        // every open flag of the rejected RFI is superseded
        for (const f of openFlags(s).filter((x) => x.rfiId === target.id)) {
          expect(gone).toContain(f.id);
        }
        for (const flagId of gone) {
          await resolveFlag(q, flagId, { resolution: 'SUPERSEDED', by: null });
        }
      });
      return 'reject';
    }
    return null;
  }

  // ------------------------------------------------------------ probe writes

  /**
   * Builds a probe write: { after, expectedCode, write } where `after` is the
   * domain's resulting state, `expectedCode` the SQLSTATE the database must
   * raise (null: it must accept) and `write(q)` the database write.
   */
  function probe(pkg, s, op) {
    const asOf = s.asOf;
    if (op.kind === 'probeApprove' || op.kind === 'probeSubmit') {
      const layerId = LID[op.layer];
      let range = r(op.start, Math.min(op.start + op.len, U));
      if (op.kind === 'probeSubmit' && !op.wild) {
        // aim at approved coverage of the layer
        const approved = effectiveApproved(factsOf(s, layerId));
        if (approved.length) {
          const piece = approved[op.a % approved.length];
          const start = piece.start + (op.a % (piece.end - piece.start));
          range = r(start, start + 1 + (op.b % (U - start)));
        }
      }
      const status = op.kind === 'probeApprove' ? 'APPROVED' : 'SUBMITTED';
      const rfi = candidate(s, layerId, range, status);
      const after = {
        ...s,
        rfis: [...s.rfis, rfi],
        segments:
          status === 'APPROVED'
            ? [...s.segments, { id: 'probe-seg', rfiId: rfi.id, layerId, range, approvedAt: asOf }]
            : s.segments,
      };
      // the overlap rule (BR-31) is backed by DB6 (approved) and DB1 (open)
      const overlap = noOverlapOnLayer({ ...s, layerId, range, rfiId: rfi.id });
      const approvedOverlap = overlap.some((v) => v.details.approved);
      const openOverlap = overlap.some((v) => v.details.rfiId);
      const breaks = checkInvariants(after).length > 0;
      const expectedCode = approvedOverlap
        ? 'RT003'
        : openOverlap
          ? '23P01'
          : breaks
            ? 'RT007'
            : null;
      return {
        after,
        expectedCode,
        expectedConstraint: expectedCode === '23P01' ? 'rfi_open_no_overlap' : undefined,
        write: (q) =>
          rfiIn(q, {
            packageId: pkg,
            layerId,
            startM: range.start,
            endM: range.end,
            createdBy: contractor(),
            to: status,
          }),
      };
    }

    if (op.kind === 'probeClear') {
      const open = openFlags(s);
      if (!open.length) return null;
      const refusedByGuard = open.filter(
        (f) => checkClearFlag({ ...s, flagId: f.id, note: 'probe' }).length > 0,
      );
      const pool = op.low && refusedByGuard.length ? refusedByGuard : open;
      const f = pool[op.pick % pool.length];
      const guardRefuses = checkClearFlag({ ...s, flagId: f.id, note: 'probe' }).length > 0;
      const after = {
        ...s,
        flags: s.flags.map((x) =>
          x.id === f.id ? { ...x, resolvedAt: asOf, resolution: 'CLEARED' } : x,
        ),
      };
      return {
        after,
        guardRefuses,
        expectedCode: checkInvariants(after).length > 0 ? 'RT007' : null,
        write: (q) => resolveFlag(q, f.id, { resolution: 'CLEARED', note: 'probe' }),
      };
    }

    if (op.kind === 'probeRevoke') {
      if (!s.segments.length) return null;
      const segment = s.segments[op.pick % s.segments.length];
      const own = s.revocations.filter((v) => v.segmentId === segment.id);
      const seg = segment.range;
      let start = seg.start + (op.a % (seg.end - seg.start));
      if (op.low && own.length) {
        // start inside an earlier revocation of the same approval
        const v = own[op.a % own.length].range;
        start = v.start + (op.a % (v.end - v.start));
      }
      const range = r(start, start + 1 + (op.b % (seg.end - start)));
      const revocation = {
        id: 'probe-rev',
        segmentId: segment.id,
        rfiId: segment.rfiId,
        layerId: segment.layerId,
        range,
        revokedAt: asOf,
        source: 'LAB_TEST',
        sourceFlagId: null,
      };
      const remaining = subtract(
        [seg],
        [...own, revocation].map((v) => v.range),
      );
      const status = remaining.length ? 'PARTLY_APPROVED' : 'REVOKED';
      const target = s.rfis.find((x) => x.id === segment.rfiId);
      const after = {
        ...s,
        revocations: [...s.revocations, revocation],
        rfis: s.rfis.map((x) => (x.id === target.id ? { ...x, status } : x)),
      };
      const breaches = checkInvariants(after);
      const double = breaches.some((b) => b.invariant === 'NO_DOUBLE_REVOCATION');
      return {
        after,
        expectedCode: double ? '23P01' : breaches.length ? 'RT007' : null,
        expectedConstraint: double ? 'revocation_no_double' : undefined,
        write: async (q) => {
          await revoke(q, segment.id, {
            startM: range.start,
            endM: range.end,
            updateStatus: false,
          });
          if (target.status !== status) await updateRfi(q, target.id, { status });
        },
      };
    }
    return null;
  }

  async function probeStep(pkg, t, s, op) {
    const p = probe(pkg, s, op);
    if (!p) return null;
    const context = `${op.kind} ${JSON.stringify(op)}`;
    if (p.expectedCode === 'RT007') {
      // the breach rows the database sees before commit equal the domain's
      const dbRows = await probeBreaches(
        db.pool,
        { packageId: pkg, actorId: ref.users.engineer.id, at: t },
        p.write,
      );
      // the probe's new RFI has a database uuid; the domain calls it probe-rfi
      const known = new Set(s.rfis.map((x) => x.id));
      const renamed = sortBreaches(
        dbRows.map((b) =>
          b.rfi_id !== null && !known.has(b.rfi_id) ? { ...b, rfi_id: 'probe-rfi' } : b,
        ),
      );
      expect(renamed, `breach rows for ${context}`).toEqual(domainBreachRows(p.after));
    }
    const before = await snapshot(db.pool, pkg);
    let err = null;
    try {
      await run(pkg, t, p.write);
    } catch (e) {
      err = e;
    }
    if (p.expectedCode === null) {
      expect(
        err,
        `DISAGREEMENT: the domain accepts ${context} but the database refused: ${err?.code} ${err?.message}`,
      ).toBeNull();
      stats.probes.accepted += 1;
      if (p.guardRefuses) stats.guardRefusedClearAccepted += 1;
      return 'accepted';
    }
    expect(
      err?.code,
      `DISAGREEMENT: the domain expects ${p.expectedCode} for ${context}, the database gave ` +
        `${err ? `${err.code} ${err.message}` : 'success'}`,
    ).toBe(p.expectedCode);
    if (p.expectedConstraint) expect(err.constraint).toBe(p.expectedConstraint);
    expect(await snapshot(db.pool, pkg), `refused ${context} changed the database`).toEqual(before);
    count(stats.probes.refused, `${op.kind}:${err.code}`);
    return 'refused';
  }

  // ------------------------------------------------------------ the property

  /** After a step: coverage per layer and both invariant views agree. */
  async function crossCheck(pkg, asOf) {
    const s = await loadState(db.pool, pkg, asOf);
    const certifiedByLayer = [];
    for (const layerId of LID) {
      const fromDb = await dbCoverage(db.pool, pkg, layerId, new Date(asOf));
      expect(fromDb).toEqual(domainCoverage(s, layerId));
      certifiedByLayer.push(fromDb.certified);
    }
    expect(await invariantBreaches(db.pool, pkg)).toEqual([]);
    expect(checkInvariants(s)).toEqual([]);
    return certifiedByLayer;
  }

  it('valid histories are accepted, invalid writes refused exactly when the domain says so', async () => {
    await fc.assert(
      fc.asyncProperty(
        baseArb,
        fc.array(opArb, { minLength: 20, maxLength: 35 }),
        async (base, ops) => {
          stats.runs += 1;
          const pkg = await createPackage(db.pool, ref);
          const history = [];
          // a stack of 0-3 layers over one range first, through the same valid steps
          const stack = Array.from({ length: base.layers }, (_, layer) => ({
            kind: 'approve',
            layer,
            wild: true,
            start: base.start,
            len: base.end - base.start,
          }));
          for (const op of [...stack, ...ops]) {
            const t = tick();
            const s = await loadState(db.pool, pkg, t.getTime());
            const outcome = op.kind.startsWith('probe')
              ? await probeStep(pkg, t, s, op)
              : await validStep(pkg, t, s, op);
            if (outcome && !op.kind.startsWith('probe')) count(stats.valid, outcome);
            if (!outcome) count(stats.skipped, op.kind);
            stats.steps += 1;
            history.push([t.getTime(), await crossCheck(pkg, t.getTime())]);
          }
          // later events never change an earlier answer, on either side
          const final = await loadState(db.pool, pkg, history.at(-1)[0]);
          for (const [asOf, certifiedByLayer] of history) {
            for (const [i, layerId] of LID.entries()) {
              const fromDb = await dbCoverage(db.pool, pkg, layerId, new Date(asOf));
              expect(fromDb.certified).toEqual(certifiedByLayer[i]);
              expect(fromDb).toEqual(domainCoverage(final, layerId, asOf));
            }
          }
        },
      ),
      { numRuns: NUM_RUNS, endOnFailure: true, ...(SEED ? { seed: Number(SEED) } : {}) },
    );
    expect(stats.runs).toBeGreaterThanOrEqual(NUM_RUNS);
  }, 300_000);

  it('reports what the cross-check exercised', () => {
    console.info(`DB/domain cross-check: ${JSON.stringify(stats)}`); // eslint-disable-line no-console
    expect(stats.steps).toBeGreaterThan(0);
    if (NUM_RUNS >= 10) {
      // conservative floors: the generator must reach both sides of the verdict
      const refused = Object.values(stats.probes.refused).reduce((a, b) => a + b, 0);
      expect(stats.valid.approve ?? 0).toBeGreaterThanOrEqual(10);
      expect(refused).toBeGreaterThanOrEqual(5);
    }
  });
});
