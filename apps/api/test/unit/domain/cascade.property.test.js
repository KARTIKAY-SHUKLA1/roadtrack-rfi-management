// Property-based simulation of Variant B. fast-check generates random
// histories of approvals, submissions, drafts, revocations, flag clears,
// flag revocations and rejections. Every step goes through the real rule
// pipeline, planners and guards; after every step all invariants must hold,
// and each revocation plan is checked against independent expectations.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { intersect, normalize, subtract } from '@roadtrack/shared';
import {
  checkClearFlag,
  checkResolveByRevoke,
  flagRevocationRanges,
  indexState,
  liveRangeOf,
  revocationImpact,
  supersededFlags,
} from '../../../src/domain/cascade.js';
import { checkInvariants } from '../../../src/domain/invariants.js';
import { certified, effectiveApproved, kmDone } from '../../../src/domain/coverage.js';
import { RULESETS, runRules } from '../../../src/domain/rules/index.js';
import {
  applyPlan,
  maxRevisionInTree,
  r,
  resolveFlags,
  rfi,
  seg,
  setStatus,
} from './variantB.fixtures.js';

const U = 120; // metres: small, so ranges overlap often
const LAYERS = [
  { id: 1, code: 'A', sequence: 1 },
  { id: 2, code: 'B', sequence: 2 },
  { id: 3, code: 'C', sequence: 3 },
];
const PKG = { id: 1, code: 'P', startM: 0, endM: U };
const OPEN = ['SUBMITTED', 'SCHEDULED', 'INSPECTED'];

// New RFIs on upper layers usually pick a range inside the certified coverage
// of the layer below (so stacks actually form); `wild` ones pick any range.
const newRfiOp = (kind) =>
  fc.record({
    kind: fc.constant(kind),
    layer: fc.integer({ min: 1, max: 3 }),
    start: fc.integer({ min: 0, max: U - 1 }),
    len: fc.integer({ min: 1, max: 70 }),
    wild: fc.boolean(),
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
  { arbitrary: newRfiOp('approve'), weight: 6 },
  { arbitrary: newRfiOp('submit'), weight: 2 },
  { arbitrary: newRfiOp('draft'), weight: 1 },
  { arbitrary: pickOp('approveDraft'), weight: 6 },
  { arbitrary: pickOp('revoke'), weight: 4 },
  { arbitrary: pickOp('clear'), weight: 5 },
  { arbitrary: pickOp('flagRevoke'), weight: 2 },
  { arbitrary: pickOp('reject'), weight: 1 },
);

const facts = (s, layerId, asOf = s.asOf) => ({
  layerId,
  asOf,
  segments: s.segments,
  revocations: s.revocations,
  flags: s.flags,
});
const live = (s, x) => liveRangeOf(x, s, indexState(s).segmentByRfi);
const openFlags = (s) =>
  s.flags.filter(
    (f) =>
      f.raisedAt <= s.asOf &&
      (f.resolvedAt === null || f.resolvedAt === undefined || f.resolvedAt > s.asOf),
  );
const above = (layerId) => LAYERS.filter((l) => l.id > layerId).map((l) => l.id);

const stats = {
  runs: 0,
  steps: 0,
  revocations: 0,
  flagsRaised: 0,
  draftApprovals: 0,
  clears: 0,
  refusedClears: 0,
  flagRevokes: 0,
  rejects: 0,
  drafts: 0,
};

/** Checks one revocation plan against independent expectations, then applies it. */
function revokeAndCheck(s, target, X, extra, n) {
  const max = maxRevisionInTree(s, target.id);
  const plan = revocationImpact({
    ...s,
    rfiId: target.id,
    range: X,
    revocationId: `V${n}`,
    maxRevisionInTree: max,
    ...extra,
  });

  // flags: every live RFI above gets exactly X ∩ live range, nothing else
  for (const other of s.rfis) {
    const flags = plan.flagsToRaise.filter((f) => f.rfiId === other.id);
    const expected =
      above(target.layerId).includes(other.layerId) && other.status !== 'DRAFT'
        ? intersect([X], live(s, other))
        : [];
    expect(normalize(flags.map((f) => f.range))).toEqual(expected);
  }
  // drafts above that overlap X are previewed, never flagged
  const expectedDrafts = s.rfis
    .filter((x) => x.status === 'DRAFT' && above(target.layerId).includes(x.layerId))
    .filter((x) => intersect([X], [x.range]).length > 0)
    .map((x) => x.id)
    .sort();
  expect(plan.affectedDrafts.map((d) => d.rfiId).sort()).toEqual(expectedDrafts);
  // rework: exactly X, numbered after the tree maximum
  expect(plan.rework.range).toEqual(X);
  expect(plan.rework.revision).toBe(max + 1);

  const before = LAYERS.map((l) => effectiveApproved(facts(s, l.id)));
  const kmBefore = LAYERS.map((l) => kmDone(facts(s, l.id)));
  const next = applyPlan(s, plan, {
    reworkId: `R${n}w`,
    flagIds: plan.flagsToRaise.map((_, i) => `F${n}_${i}`),
  });
  const after = LAYERS.map((l) => effectiveApproved(facts(next, l.id)));
  LAYERS.forEach((l, i) => {
    if (l.id === target.layerId) {
      // revocation never restores coverage and removes exactly X
      expect(subtract(after[i], before[i])).toEqual([]);
      expect(subtract(before[i], after[i])).toEqual([X]);
    } else {
      expect(after[i]).toEqual(before[i]); // approvals on other layers untouched
    }
    const kmAfter = kmDone(facts(next, l.id));
    if (l.id < target.layerId)
      expect(kmAfter).toBe(kmBefore[i]); // layers below unaffected
    else expect(kmAfter).toBeLessThanOrEqual(kmBefore[i]);
  });
  stats.revocations += 1;
  stats.flagsRaised += plan.flagsToRaise.length;
  return next;
}

function step(s, op, n) {
  if (op.kind === 'approve' || op.kind === 'submit' || op.kind === 'draft') {
    let range = r(op.start, Math.min(op.start + op.len, U));
    const ground = op.layer > 1 && !op.wild ? certified(facts(s, op.layer - 1)) : [];
    if (ground.length) {
      const piece = ground[op.a % ground.length];
      const start = piece.start + (op.a % (piece.end - piece.start));
      range = r(start, start + 1 + (op.b % (piece.end - start)));
    }
    const candidate = rfi(`R${n}`, op.layer, 'DRAFT', range.start, range.end, { serial: n });
    if (op.kind === 'draft') {
      stats.drafts += 1;
      return { ...s, rfis: [...s.rfis, candidate] };
    }
    const ctx = { ...s, pkg: PKG, layerId: op.layer, range, rfiId: candidate.id };
    if (runRules(RULESETS.submit, ctx).length) return s;
    if (op.kind === 'submit')
      return { ...s, rfis: [...s.rfis, { ...candidate, status: 'SUBMITTED' }] };
    if (runRules(RULESETS.approve, ctx).length) return s;
    return {
      ...s,
      rfis: [...s.rfis, { ...candidate, status: 'APPROVED' }],
      segments: [
        ...s.segments,
        seg(`S${n}`, candidate.id, op.layer, range.start, range.end, s.asOf),
      ],
    };
  }

  if (op.kind === 'approveDraft') {
    // e.g. the rework draft of a revocation is submitted, inspected and approved
    const drafts = s.rfis.filter((x) => x.status === 'DRAFT');
    const rework = drafts.filter((x) => x.origin === 'REVOCATION_REWORK');
    const pool = op.low && rework.length ? rework : drafts;
    if (!pool.length) return s;
    const draft = pool[op.pick % pool.length];
    const ctx = { ...s, pkg: PKG, layerId: draft.layerId, range: draft.range, rfiId: draft.id };
    if (runRules(RULESETS.submit, ctx).length || runRules(RULESETS.approve, ctx).length) return s;
    stats.draftApprovals += 1;
    return {
      ...setStatus(s, draft.id, 'APPROVED'),
      segments: [
        ...s.segments,
        seg(`S${n}`, draft.id, draft.layerId, draft.range.start, draft.range.end, s.asOf),
      ],
    };
  }

  if (op.kind === 'revoke') {
    const targets = s.rfis.filter(
      (x) => (x.status === 'APPROVED' || x.status === 'PARTLY_APPROVED') && live(s, x).length,
    );
    if (!targets.length) return s;
    // half of the revocations hit the lowest approved layer, so the cascade has work to do
    const lowest = Math.min(...targets.map((x) => x.layerId));
    const pool = op.low ? targets.filter((x) => x.layerId === lowest) : targets;
    const target = pool[op.pick % pool.length];
    const [piece] = live(s, target);
    const start = piece.start + (op.a % (piece.end - piece.start));
    const end = start + 1 + (op.b % (piece.end - start));
    return revokeAndCheck(s, target, r(start, end), {}, n);
  }

  const open = openFlags(s);
  if (op.kind === 'clear' && open.length) {
    // try the open flags in turn (starting at a random one); clear the first allowed
    const order = open.map((_, i) => open[(op.pick + i) % open.length]);
    const f = order.find((x) => {
      // without a note it is always refused
      expect(
        checkClearFlag({ ...s, flagId: x.id, note: '' }).some((v) =>
          /note is required/.test(v.message),
        ),
      ).toBe(true);
      const refused = checkClearFlag({ ...s, flagId: x.id, note: 'retested' }).length > 0;
      if (refused) stats.refusedClears += 1;
      return !refused;
    });
    if (!f) return s;
    // allowed only when the layer below is certified over flag ∩ live range
    const target = s.rfis.find((x) => x.id === f.rfiId);
    const affected = intersect([f.range], live(s, target));
    expect(subtract(affected, certified(facts(s, f.layerId - 1)))).toEqual([]);
    stats.clears += 1;
    const next = resolveFlags(s, [f.id], 'CLEARED');
    expect(next.revocations).toBe(s.revocations); // clearing never touches revocation history
    return next;
  }

  if (op.kind === 'flagRevoke' && open.length) {
    const f = open[op.pick % open.length];
    if (checkResolveByRevoke({ ...s, flagId: f.id }).length) return s;
    const ranges = flagRevocationRanges({ ...s, flagId: f.id });
    if (ranges.length !== 1) return s; // two pieces need two revocations (see finding A1)
    stats.flagRevokes += 1;
    const target = s.rfis.find((x) => x.id === f.rfiId);
    return revokeAndCheck(
      s,
      target,
      ranges[0],
      { source: 'FLAG_RESOLUTION', sourceFlagId: f.id },
      n,
    );
  }

  if (op.kind === 'reject') {
    const openRfis = s.rfis.filter((x) => OPEN.includes(x.status));
    if (!openRfis.length) return s;
    const target = openRfis[op.pick % openRfis.length];
    const rejected = setStatus(s, target.id, 'REJECTED');
    const gone = supersededFlags(rejected);
    // every open flag of the rejected RFI is superseded
    for (const f of openFlags(s).filter((x) => x.rfiId === target.id)) expect(gone).toContain(f.id);
    stats.rejects += 1;
    return resolveFlags(rejected, gone, 'SUPERSEDED');
  }
  return s;
}

describe('Variant B simulation (properties)', () => {
  it('random histories keep every invariant, and history is reproducible as-of', () => {
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 10, maxLength: 40 }), (ops) => {
        stats.runs += 1;
        let s = { layers: LAYERS, asOf: 0, segments: [], revocations: [], flags: [], rfis: [] };
        const history = [];
        ops.forEach((op, i) => {
          const n = i + 1;
          s = step({ ...s, asOf: n * 10 }, op, n);
          stats.steps += 1;
          expect(checkInvariants(s)).toEqual([]);
          history.push([s.asOf, LAYERS.map((l) => kmDone(facts(s, l.id)))]);
        });
        // later events never change an earlier answer
        for (const [asOf, kms] of history) {
          expect(LAYERS.map((l) => kmDone(facts(s, l.id, asOf)))).toEqual(kms);
        }
        // duplicating every flag (new ids) never changes progress: union semantics
        const doubled = {
          ...s,
          flags: [...s.flags, ...s.flags.map((f) => ({ ...f, id: `${f.id}-dup` }))],
        };
        expect(LAYERS.map((l) => kmDone(facts(doubled, l.id)))).toEqual(
          LAYERS.map((l) => kmDone(facts(s, l.id))),
        );
      }),
      { numRuns: 250 },
    );
    // the generator must actually exercise the interesting paths
    // (conservative floors; the full recovery path is covered by the next test)
    expect(stats.revocations).toBeGreaterThan(100);
    expect(stats.flagsRaised).toBeGreaterThan(15);
    expect(stats.draftApprovals).toBeGreaterThan(50);
    expect(stats.refusedClears).toBeGreaterThan(5);
    expect(stats.rejects).toBeGreaterThan(5);
  });

  it('reports what the simulation exercised', () => {
    // visible in verbose test output; asserted above
    expect(stats.runs).toBeGreaterThanOrEqual(250);
    console.info(`Variant B simulation: ${JSON.stringify(stats)}`); // eslint-disable-line no-console
  });
});

describe('revoke, rework and clear bottom-up (property)', () => {
  // A random three-layer stack on nested ranges, and a random X on layer A.
  const scenarioArb = fc
    .record({
      bStart: fc.nat(U - 2),
      cStart: fc.nat(U - 2),
      xStart: fc.nat(U - 1),
      x: fc.nat(),
      b: fc.nat(),
      c: fc.nat(),
    })
    .map(({ bStart, cStart, xStart, x, b, c }) => {
      const bRange = r(bStart, bStart + 1 + (b % (U - bStart)));
      const cFrom = bRange.start + (cStart % (bRange.end - bRange.start));
      const cRange = r(cFrom, cFrom + 1 + (c % (bRange.end - cFrom)));
      return { bRange, cRange, X: r(xStart, xStart + 1 + (x % (U - xStart))) };
    });

  it('the stack is flagged exactly, clears only bottom-up, and recovers its progress', () => {
    fc.assert(
      fc.property(scenarioArb, ({ bRange, cRange, X }) => {
        let s = {
          layers: LAYERS,
          asOf: 10,
          rfis: [
            rfi('A', 1, 'APPROVED', 0, U, { serial: 1 }),
            rfi('B', 2, 'APPROVED', bRange.start, bRange.end, { serial: 2 }),
            rfi('C', 3, 'APPROVED', cRange.start, cRange.end, { serial: 3 }),
          ],
          segments: [
            seg('sA', 'A', 1, 0, U, 1),
            seg('sB', 'B', 2, bRange.start, bRange.end, 2),
            seg('sC', 'C', 3, cRange.start, cRange.end, 3),
          ],
          revocations: [],
          flags: [],
        };
        const kmBefore = LAYERS.map((l) => kmDone(facts(s, l.id)));

        // 1. revoke X on A: B and C are flagged on exactly X ∩ their range
        const plan = revocationImpact({
          ...s,
          rfiId: 'A',
          range: X,
          revocationId: 'V',
          maxRevisionInTree: 0,
        });
        const expectedFlags = [
          ['B', intersect([X], [bRange])],
          ['C', intersect([X], [cRange])],
        ].flatMap(([id, ranges]) => ranges.map((range) => [id, range]));
        expect(plan.flagsToRaise.map((f) => [f.rfiId, f.range])).toEqual(expectedFlags);
        s = applyPlan(s, plan, {
          reworkId: 'Aw',
          flagIds: plan.flagsToRaise.map((f) => `F${f.rfiId}`),
        });
        expect(checkInvariants(s)).toEqual([]);

        // nothing can be cleared before the rework is approved
        for (const f of openFlags(s)) {
          expect(checkClearFlag({ ...s, flagId: f.id, note: 'n' }).map((v) => v.code)).toContain(
            'CLEAR_GUARD',
          );
        }

        // 2. the rework draft of A (exactly X) is approved: A is recertified
        s = { ...s, asOf: 20 };
        const ctx = { ...s, pkg: PKG, layerId: 1, range: X, rfiId: 'Aw' };
        expect(runRules(RULESETS.approve, ctx)).toEqual([]);
        s = {
          ...setStatus(s, 'Aw', 'APPROVED'),
          segments: [...s.segments, seg('sAw', 'Aw', 1, X.start, X.end, 20)],
        };
        expect(checkInvariants(s)).toEqual([]);

        // 3. bottom-up: C cannot clear while B is still at risk over C's flag
        const fc_ = s.flags.find((f) => f.rfiId === 'C');
        const fb = s.flags.find((f) => f.rfiId === 'B');
        if (fc_ && fb) {
          expect(checkClearFlag({ ...s, flagId: fc_.id, note: 'n' }).map((v) => v.code)).toEqual([
            'CLEAR_GUARD',
          ]);
        }
        if (fb) {
          s = { ...s, asOf: 30 };
          expect(checkClearFlag({ ...s, flagId: fb.id, note: 'B retested' })).toEqual([]);
          s = resolveFlags(s, [fb.id], 'CLEARED');
          expect(checkInvariants(s)).toEqual([]);
        }
        if (fc_) {
          s = { ...s, asOf: 40 };
          expect(checkClearFlag({ ...s, flagId: fc_.id, note: 'C retested' })).toEqual([]);
          s = resolveFlags(s, [fc_.id], 'CLEARED');
          expect(checkInvariants(s)).toEqual([]);
        }

        // 4. progress is fully restored, and the revocation stays on record
        expect(LAYERS.map((l) => kmDone(facts(s, l.id)))).toEqual(kmBefore);
        expect(s.revocations.map((v) => v.id)).toEqual(['V']);
      }),
      { numRuns: 500 },
    );
  });
});
