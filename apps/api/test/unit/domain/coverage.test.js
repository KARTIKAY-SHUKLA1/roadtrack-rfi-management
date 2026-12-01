import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ERROR_CODES, intersect, subtract, totalLength } from '@roadtrack/shared';
import {
  certified,
  effectiveApproved,
  kmDone,
  openRisk,
  progress,
} from '../../../src/domain/coverage.js';
import { DomainError } from '../../../src/domain/errors.js';
import * as domain from '../../../src/domain/index.js';

// ---------- fact builders ----------
const r = (start, end) => ({ start, end });
const seg = (id, layerId, start, end, approvedAt) => ({
  id,
  rfiId: `rfi-${id}`,
  layerId,
  range: r(start, end),
  approvedAt,
});
const rev = (id, segmentId, layerId, start, end, revokedAt) => ({
  id,
  segmentId,
  layerId,
  range: r(start, end),
  revokedAt,
});
const flag = (id, layerId, start, end, raisedAt, resolvedAt = null) => ({
  id,
  rfiId: `rfi-${id}`,
  revocationId: `rev-${id}`,
  layerId,
  range: r(start, end),
  raisedAt,
  resolvedAt,
});

const LAYER = { GSB: 3, WMM: 4, DBM: 5, BC: 6 };
const facts = (over = {}) => ({ segments: [], revocations: [], flags: [], ...over });

function errorOf(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected an error');
}

const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

// ===========================================================================
// Mandatory acceptance cases
// ===========================================================================
describe('Case 1: duplicate risk flags are counted once (§10, §11 T7)', () => {
  const input = {
    layerId: LAYER.DBM,
    asOf: 100,
    segments: [seg('D1', LAYER.DBM, 10000, 10400, 10)],
    revocations: [],
    flags: [
      flag('F2', LAYER.DBM, 10100, 10300, 50),
      flag('F5', LAYER.DBM, 10300, 10400, 60),
      flag('F7', LAYER.DBM, 10100, 10300, 70), // duplicate of F2
    ],
  };

  it('approved = 0.400 km', () => {
    expect(progress(input).approvedKm).toBe(0.4);
  });

  it('risk union = [10100, 10400)', () => {
    expect(openRisk(input)).toEqual([r(10100, 10400)]);
  });

  it('certified = [10000, 10100) = 0.100 km, never negative', () => {
    expect(certified(input)).toEqual([r(10000, 10100)]);
    expect(kmDone(input)).toBe(0.1);
    // the forbidden length arithmetic would give 0.4 - 0.2 - 0.1 - 0.2 = -0.1
    expect(kmDone(input)).toBeGreaterThanOrEqual(0);
  });
});

describe('Case 2: revocation then re-approval (§11 "Revocation is permanent")', () => {
  const base = {
    layerId: LAYER.GSB,
    segments: [
      seg('S1', LAYER.GSB, 10000, 10500, 10), // original approval
      seg('S2', LAYER.GSB, 10100, 10300, 300), // re-approval after rework
    ],
    revocations: [rev('V1', 'S1', LAYER.GSB, 10100, 10300, 200)],
    flags: [],
  };

  it('before the revocation the original approval counts in full', () => {
    expect(kmDone({ ...base, asOf: 199 })).toBe(0.5);
  });

  it('after the revocation the revoked stretch is gone', () => {
    expect(effectiveApproved({ ...base, asOf: 200 })).toEqual([r(10000, 10100), r(10300, 10500)]);
    expect(kmDone({ ...base, asOf: 299 })).toBe(0.3);
  });

  it('the re-approval counts in full: V1 only subtracts from S1, never from S2', () => {
    expect(effectiveApproved({ ...base, asOf: 300 })).toEqual([r(10000, 10500)]);
    expect(kmDone({ ...base, asOf: 300 })).toBe(0.5);
  });
});

describe('Case 3: flags on unapproved metres do not reduce progress', () => {
  it('a flag entirely outside approved coverage changes nothing', () => {
    const input = {
      layerId: LAYER.WMM,
      asOf: 100,
      segments: [seg('W1', LAYER.WMM, 10000, 10300, 10)],
      revocations: [],
      flags: [flag('F', LAYER.WMM, 10500, 10700, 20)],
    };
    expect(kmDone(input)).toBe(0.3);
    expect(progress(input).atRiskM).toBe(0);
  });

  it('a flag partly outside only removes the approved part it covers', () => {
    const input = {
      layerId: LAYER.WMM,
      asOf: 100,
      segments: [seg('W1', LAYER.WMM, 10000, 10300, 10)],
      revocations: [],
      flags: [flag('F', LAYER.WMM, 10200, 10700, 20)],
    };
    expect(certified(input)).toEqual([r(10000, 10200)]);
    expect(progress(input).atRisk).toEqual([r(10200, 10300)]);
  });
});

describe('Case 4: as-of boundaries (facts at exactly T)', () => {
  const T = 1_000;
  const S = seg('S', LAYER.GSB, 0, 1000, T);

  it('an approval made exactly at T counts at T, not just before', () => {
    const input = facts({ layerId: LAYER.GSB, segments: [S] });
    expect(kmDone({ ...input, asOf: T })).toBe(1);
    expect(kmDone({ ...input, asOf: T - 1 })).toBe(0);
  });

  it('a revocation made exactly at T counts at T', () => {
    const input = facts({
      layerId: LAYER.GSB,
      segments: [seg('S', LAYER.GSB, 0, 1000, 0)],
      revocations: [rev('V', 'S', LAYER.GSB, 0, 400, T)],
    });
    expect(kmDone({ ...input, asOf: T })).toBe(0.6);
    expect(kmDone({ ...input, asOf: T - 1 })).toBe(1);
  });

  it('a flag raised exactly at T counts at T', () => {
    const input = facts({
      layerId: LAYER.GSB,
      segments: [seg('S', LAYER.GSB, 0, 1000, 0)],
      flags: [flag('F', LAYER.GSB, 0, 250, T)],
    });
    expect(kmDone({ ...input, asOf: T })).toBe(0.75);
    expect(kmDone({ ...input, asOf: T - 1 })).toBe(1);
  });

  it('a flag resolved exactly at T is no longer open at T', () => {
    const input = facts({
      layerId: LAYER.GSB,
      segments: [seg('S', LAYER.GSB, 0, 1000, 0)],
      flags: [flag('F', LAYER.GSB, 0, 250, 0, T)],
    });
    expect(openRisk({ ...input, asOf: T - 1 })).toEqual([r(0, 250)]);
    expect(openRisk({ ...input, asOf: T })).toEqual([]);
    expect(kmDone({ ...input, asOf: T })).toBe(1);
  });

  it('treats a missing resolvedAt (undefined) like null: still open', () => {
    const f = flag('F', LAYER.GSB, 0, 250, 0);
    delete f.resolvedAt;
    expect(openRisk({ layerId: LAYER.GSB, asOf: 10 ** 12, flags: [f] })).toEqual([r(0, 250)]);
  });
});

describe('Case 5: panel scenario partial approval gives 0.300 km (§3 step 3, §8)', () => {
  // GSB approved on 10+000-10+500 and 10+700-11+000; a WMM RFI on
  // 10+000-10+500 is approved only on 10+000-10+300.
  const input = facts({
    segments: [
      seg('G-a', LAYER.GSB, 10000, 10500, 1),
      seg('G-b', LAYER.GSB, 10700, 11000, 2),
      seg('W-part', LAYER.WMM, 10000, 10300, 3),
    ],
  });

  it('WMM km done = 0.300', () => {
    expect(kmDone({ ...input, layerId: LAYER.WMM, asOf: 10 })).toBe(0.3);
    expect(progress({ ...input, layerId: LAYER.WMM, asOf: 10 }).certifiedM).toBe(300);
  });

  it('GSB approved = 0.800 km across its two stretches', () => {
    expect(effectiveApproved({ ...input, layerId: LAYER.GSB, asOf: 10 })).toEqual([
      r(10000, 10500),
      r(10700, 11000),
    ]);
    expect(kmDone({ ...input, layerId: LAYER.GSB, asOf: 10 })).toBe(0.8);
  });
});

// ===========================================================================
// The Variant B walkthrough, ARCHITECTURE §11 and §12
// ===========================================================================
describe('§11 worked cascade and §12 as-of table', () => {
  const T = (n) => n * 1000;
  const walkthrough = {
    segments: [
      seg('S_G1', LAYER.GSB, 10000, 10500, T(1)),
      seg('S_W1', LAYER.WMM, 10000, 10500, T(2)),
      seg('S_D1', LAYER.DBM, 10000, 10400, T(3)),
      seg('S_G1R1', LAYER.GSB, 10100, 10300, T(10)),
      seg('S_W1R1', LAYER.WMM, 10100, 10300, T(11)),
      seg('S_G1R2', LAYER.GSB, 10300, 10450, T(12)),
    ],
    revocations: [
      rev('V1', 'S_G1', LAYER.GSB, 10100, 10300, T(5)),
      rev('V2', 'S_G1', LAYER.GSB, 10300, 10450, T(6)),
      rev('V3', 'S_W1', LAYER.WMM, 10100, 10300, T(7)),
      rev('V4', 'S_D1', LAYER.DBM, 10100, 10300, T(9)),
    ],
    flags: [
      flag('F1', LAYER.WMM, 10100, 10300, T(5), T(7)), // resolved by REVOKE
      flag('F2', LAYER.DBM, 10100, 10300, T(5), T(9)), // resolved by REVOKE
      flag('F3', LAYER.BC, 10100, 10300, T(5), T(8)), // superseded (B1 rejected)
      flag('F4', LAYER.WMM, 10300, 10450, T(6), T(13)), // cleared
      flag('F5', LAYER.DBM, 10300, 10400, T(6), T(14)), // cleared
      flag('F6', LAYER.BC, 10300, 10400, T(6), T(8)), // superseded
      flag('F7', LAYER.DBM, 10100, 10300, T(7), T(9)), // duplicate of F2, superseded
      flag('F8', LAYER.BC, 10100, 10300, T(7), T(8)), // superseded
    ],
  };
  const km = (layerId, n) => kmDone({ ...walkthrough, layerId, asOf: T(n) });

  // [T, GSB, WMM, DBM, BC] exactly as printed in the §11 table
  it.each([
    [3, 0.5, 0.5, 0.4, 0],
    [4, 0.5, 0.5, 0.4, 0],
    [5, 0.3, 0.3, 0.2, 0],
    [6, 0.15, 0.15, 0.1, 0],
    [7, 0.15, 0.15, 0.1, 0],
    [8, 0.15, 0.15, 0.1, 0],
    [9, 0.15, 0.15, 0.1, 0],
    [10, 0.35, 0.15, 0.1, 0],
    [11, 0.35, 0.35, 0.1, 0],
    [12, 0.5, 0.35, 0.1, 0],
    [13, 0.5, 0.5, 0.1, 0],
    [14, 0.5, 0.5, 0.2, 0],
  ])('T%i: GSB %f, WMM %f, DBM %f, BC %f', (n, gsb, wmm, dbm, bc) => {
    expect(km(LAYER.GSB, n)).toBeCloseTo(gsb, 9);
    expect(km(LAYER.WMM, n)).toBeCloseTo(wmm, 9);
    expect(km(LAYER.DBM, n)).toBeCloseTo(dbm, 9);
    expect(km(LAYER.BC, n)).toBe(bc);
  });

  it('§12: resolving a flag later never changes an earlier answer', () => {
    // F4 is resolved at T13; as of T12 WMM is still 0.350
    expect(km(LAYER.WMM, 12)).toBeCloseTo(0.35, 9);
    expect(km(LAYER.WMM, 13)).toBe(0.5);
  });

  it('at T7 DBM risk is the union of F2, F5 and F7: [10100, 10400)', () => {
    expect(openRisk({ ...walkthrough, layerId: LAYER.DBM, asOf: T(7) })).toEqual([r(10100, 10400)]);
  });

  it('measures in whole metres (km values are metres / 1000)', () => {
    const p = progress({ ...walkthrough, layerId: LAYER.WMM, asOf: T(12) });
    expect(p).toMatchObject({ approvedM: 500, atRiskM: 150, certifiedM: 350 });
    expect(p.certifiedKm).toBe(350 / 1000);
  });
});

// ===========================================================================
// General behaviour
// ===========================================================================
describe('basic coverage', () => {
  it('no facts: nothing approved, nothing at risk, 0 km', () => {
    const p = progress({ layerId: 1, asOf: 0, ...facts() });
    expect(p).toEqual({
      approved: [],
      atRisk: [],
      certified: [],
      approvedM: 0,
      atRiskM: 0,
      certifiedM: 0,
      approvedKm: 0,
      atRiskKm: 0,
      certifiedKm: 0,
    });
  });

  it('one approval without revocations or flags is fully certified', () => {
    const input = facts({ layerId: 1, asOf: 5, segments: [seg('A', 1, 0, 20000, 1)] });
    expect(certified(input)).toEqual([r(0, 20000)]);
    expect(kmDone(input)).toBe(20);
  });

  it('a full revocation removes the segment entirely', () => {
    const input = facts({
      layerId: 1,
      asOf: 5,
      segments: [seg('A', 1, 100, 200, 1)],
      revocations: [rev('V', 'A', 1, 100, 200, 2)],
    });
    expect(effectiveApproved(input)).toEqual([]);
  });

  it('a revocation in the middle leaves two pieces', () => {
    const input = facts({
      layerId: 1,
      asOf: 5,
      segments: [seg('A', 1, 10000, 10500, 1)],
      revocations: [rev('V', 'A', 1, 10200, 10300, 2)],
    });
    expect(effectiveApproved(input)).toEqual([r(10000, 10200), r(10300, 10500)]);
  });

  it('several revocations of one segment combine', () => {
    const input = facts({
      layerId: 1,
      asOf: 5,
      segments: [seg('A', 1, 0, 1000, 1)],
      revocations: [rev('V1', 'A', 1, 0, 100, 2), rev('V2', 'A', 1, 50, 300, 3)],
    });
    expect(effectiveApproved(input)).toEqual([r(300, 1000)]);
  });

  it('touching approval segments merge into one stretch', () => {
    const input = facts({
      layerId: 1,
      asOf: 5,
      segments: [seg('A', 1, 10000, 10500, 1), seg('B', 1, 10500, 10700, 2)],
    });
    expect(effectiveApproved(input)).toEqual([r(10000, 10700)]);
    expect(kmDone(input)).toBe(0.7);
  });

  it('overlapping approval segments count each metre once', () => {
    const input = facts({
      layerId: 1,
      asOf: 5,
      segments: [seg('A', 1, 0, 600, 1), seg('B', 1, 400, 1000, 2)],
    });
    expect(kmDone(input)).toBe(1);
  });

  it('approved = certified + at risk', () => {
    const input = facts({
      layerId: 1,
      asOf: 5,
      segments: [seg('A', 1, 0, 1000, 1)],
      flags: [flag('F', 1, 200, 500, 2), flag('G', 1, 900, 1500, 3)],
    });
    const p = progress(input);
    expect(p.certified).toEqual([r(0, 200), r(500, 900)]);
    expect(p.atRisk).toEqual([r(200, 500), r(900, 1000)]);
    expect(p.approvedM).toBe(p.certifiedM + p.atRiskM);
  });

  it('converts metres to kilometres exactly at the end', () => {
    const km = (end) => kmDone(facts({ layerId: 1, asOf: 1, segments: [seg('A', 1, 0, end, 0)] }));
    expect(km(1)).toBe(0.001);
    expect(km(300)).toBe(0.3);
    expect(km(999)).toBe(0.999);
    expect(km(20000)).toBe(20);
  });
});

describe('layer and package isolation', () => {
  const mixed = facts({
    asOf: 10,
    segments: [seg('G', LAYER.GSB, 0, 1000, 1), seg('W', LAYER.WMM, 0, 400, 1)],
    revocations: [rev('VG', 'G', LAYER.GSB, 0, 500, 2)],
    flags: [flag('FW', LAYER.WMM, 0, 100, 3), flag('FB', LAYER.BC, 0, 1000, 3)],
  });

  it("only the requested layer's segments, revocations and flags apply", () => {
    expect(certified({ ...mixed, layerId: LAYER.GSB })).toEqual([r(500, 1000)]);
    expect(certified({ ...mixed, layerId: LAYER.WMM })).toEqual([r(100, 400)]);
    expect(certified({ ...mixed, layerId: LAYER.BC })).toEqual([]);
  });

  it('two packages computed from their own facts do not affect each other', () => {
    const pkgA = facts({ layerId: 1, asOf: 10, segments: [seg('A', 1, 0, 300, 1)] });
    const pkgB = facts({
      layerId: 1,
      asOf: 10,
      segments: [seg('B', 1, 0, 300, 1)],
      flags: [flag('FB', 1, 0, 300, 2)],
    });
    expect(kmDone(pkgA)).toBe(0.3);
    expect(kmDone(pkgB)).toBe(0);
    expect(kmDone(pkgA)).toBe(0.3);
  });
});

// ===========================================================================
// Malformed input
// ===========================================================================
describe('malformed input is rejected (VALIDATION)', () => {
  const ok = facts({ layerId: 1, asOf: 10, segments: [seg('A', 1, 0, 100, 1)] });

  it.each([
    ['missing layerId', { ...ok, layerId: undefined }, /layerId/],
    ['zero layerId', { ...ok, layerId: 0 }, /layerId/],
    ['missing asOf', { ...ok, asOf: undefined }, /asOf/],
    ['negative asOf', { ...ok, asOf: -1 }, /asOf/],
    ['fractional asOf', { ...ok, asOf: 1.5 }, /asOf/],
    ['Date asOf', { ...ok, asOf: new Date(0) }, /asOf/],
    ['missing segments', { ...ok, segments: undefined }, /segments must be an array/],
    ['missing revocations', { ...ok, revocations: undefined }, /revocations must be an array/],
    ['missing flags', { ...ok, flags: undefined }, /flags must be an array/],
    ['a null segment', { ...ok, segments: [null] }, /must be an object/],
    [
      'a segment without id',
      { ...ok, segments: [{ ...seg('A', 1, 0, 1, 1), id: '' }] },
      /non-empty text id/,
    ],
    [
      'duplicate segment ids',
      { ...ok, segments: [seg('A', 1, 0, 1, 1), seg('A', 1, 5, 6, 1)] },
      /repeats id "A"/,
    ],
    ['an invalid segment range', { ...ok, segments: [seg('A', 1, 5, 5, 1)] }, /invalid range/],
    ['a segment on layer 0', { ...ok, segments: [seg('A', 0, 0, 1, 1)] }, /invalid layerId/],
    [
      'a segment without approvedAt',
      { ...ok, segments: [seg('A', 1, 0, 1, undefined)] },
      /approvedAt/,
    ],
    [
      'a revocation of an unknown segment',
      { ...ok, revocations: [rev('V', 'X', 1, 0, 1, 2)] },
      /unknown approval segment "X"/,
    ],
    [
      'a revocation on another layer',
      { ...ok, revocations: [rev('V', 'A', 2, 0, 1, 2)] },
      /different layer/,
    ],
    [
      'a revocation outside its segment',
      { ...ok, revocations: [rev('V', 'A', 1, 50, 150, 2)] },
      /outside its approval segment/,
    ],
    [
      'a revocation with a fractional time',
      { ...ok, revocations: [rev('V', 'A', 1, 0, 10, 2.5)] },
      /revokedAt/,
    ],
    [
      'duplicate revocation ids',
      { ...ok, revocations: [rev('V', 'A', 1, 0, 10, 2), rev('V', 'A', 1, 20, 30, 2)] },
      /repeats id "V"/,
    ],
    [
      'a flag with a text range',
      { ...ok, flags: [{ ...flag('F', 1, 0, 1, 1), range: '0-1' }] },
      /invalid range/,
    ],
    [
      'a flag resolved before it was raised',
      { ...ok, flags: [flag('F', 1, 0, 10, 5, 4)] },
      /resolved before it was raised/,
    ],
    [
      'a flag with a text resolvedAt',
      { ...ok, flags: [flag('F', 1, 0, 10, 5, '6')] },
      /resolvedAt/,
    ],
    [
      'duplicate flag ids',
      { ...ok, flags: [flag('F', 1, 0, 10, 1), flag('F', 1, 0, 10, 1)] },
      /repeats id "F"/,
    ],
  ])('%s', (_label, input, message) => {
    const err = errorOf(() => progress(input));
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(ERROR_CODES.VALIDATION);
    expect(err.message).toMatch(message);
  });

  it('validates facts of every layer, not just the requested one', () => {
    const input = { ...ok, flags: [flag('F', 99, 5, 5, 1)] };
    expect(errorOf(() => kmDone(input)).code).toBe('VALIDATION');
  });
});

describe('purity', () => {
  it('never mutates its inputs and returns frozen results', () => {
    const input = facts({
      layerId: 1,
      asOf: 10,
      segments: [seg('A', 1, 0, 1000, 1), seg('B', 1, 500, 2000, 2)],
      revocations: [rev('V', 'A', 1, 100, 200, 3)],
      flags: [flag('F', 1, 300, 600, 4)],
    });
    const snapshot = JSON.stringify(input);
    deepFreeze(input);
    const p = progress(input);
    effectiveApproved(input);
    openRisk(input);
    certified(input);
    kmDone(input);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.certified)).toBe(true);
  });
});

// ===========================================================================
// Property-based tests
// ===========================================================================
// Reference model written directly from the §10 definition, one metre at a
// time: metre m is APPROVED at T if some segment of the layer approved by T
// contains m and no revocation OF THAT SEGMENT made by T contains m; it is AT
// RISK if some flag of the layer raised by T and still open at T contains m;
// it is CERTIFIED if approved and not at risk.
const U = 200; // universe of metres, small enough to force overlaps
const TMAX = 20;

function model({ layerId, asOf, segments, revocations, flags }) {
  const approved = new Array(U).fill(false);
  const risk = new Array(U).fill(false);
  for (const s of segments) {
    if (s.layerId !== layerId || s.approvedAt > asOf) continue;
    for (let m = s.range.start; m < s.range.end; m += 1) {
      const revoked = revocations.some(
        (v) => v.segmentId === s.id && v.revokedAt <= asOf && v.range.start <= m && m < v.range.end,
      );
      if (!revoked) approved[m] = true;
    }
  }
  for (const f of flags) {
    const open = f.raisedAt <= asOf && (f.resolvedAt === null || f.resolvedAt > asOf);
    if (f.layerId !== layerId || !open) continue;
    for (let m = f.range.start; m < f.range.end; m += 1) risk[m] = true;
  }
  return {
    approvedM: approved.filter(Boolean).length,
    certifiedM: approved.filter((a, m) => a && !risk[m]).length,
    certifiedBits: approved.map((a, m) => a && !risk[m]),
  };
}

function bits(ranges) {
  const out = new Array(U).fill(false);
  for (const { start, end } of ranges) for (let m = start; m < end && m < U; m += 1) out[m] = true;
  return out;
}

const rangeArb = fc
  .tuple(fc.integer({ min: 0, max: U - 1 }), fc.integer({ min: 1, max: 80 }))
  .map(([start, len]) => r(start, Math.min(start + len, U)));
const timeArb = fc.integer({ min: 0, max: TMAX });

const scenarioArb = fc
  .array(fc.record({ layerId: fc.constantFrom(1, 2), range: rangeArb, approvedAt: timeArb }), {
    maxLength: 6,
  })
  .chain((segSpecs) => {
    const segments = segSpecs.map((s, i) => ({ id: `S${i}`, rfiId: `R${i}`, ...s }));
    const revocationArb = segments.length
      ? fc
          .record({
            pick: fc.nat(),
            a: fc.nat(),
            b: fc.nat(),
            revokedAt: timeArb,
          })
          .map(({ pick, a, b, revokedAt }) => {
            const s = segments[pick % segments.length];
            const start = s.range.start + (a % (s.range.end - s.range.start));
            const end = start + 1 + (b % (s.range.end - start));
            return { segmentId: s.id, layerId: s.layerId, range: r(start, end), revokedAt };
          })
      : fc.constant(null);
    return fc.record({
      segments: fc.constant(segments),
      revocations: fc
        .array(revocationArb, { maxLength: segments.length ? 6 : 0 })
        .map((list) => list.filter(Boolean).map((v, i) => ({ id: `V${i}`, ...v }))),
      flags: fc
        .array(
          fc.record({
            layerId: fc.constantFrom(1, 2),
            range: rangeArb,
            raisedAt: timeArb,
            resolveAfter: fc.option(fc.integer({ min: 0, max: 10 }), { nil: null }),
          }),
          { maxLength: 6 },
        )
        .map((list) =>
          list.map(({ resolveAfter, ...f }, i) => ({
            id: `F${i}`,
            rfiId: `RF${i}`,
            revocationId: `RV${i}`,
            ...f,
            resolvedAt: resolveAfter === null ? null : f.raisedAt + resolveAfter,
          })),
        ),
      layerId: fc.constantFrom(1, 2),
      asOf: fc.integer({ min: 0, max: TMAX + 12 }),
    });
  });

const RUNS = { numRuns: 400 };

describe('coverage (properties)', () => {
  it('matches the per-metre model of the §10 definition', () => {
    fc.assert(
      fc.property(scenarioArb, (input) => {
        const p = progress(input);
        const m = model(input);
        expect(p.approvedM).toBe(m.approvedM);
        expect(p.certifiedM).toBe(m.certifiedM);
        expect(bits(p.certified)).toEqual(m.certifiedBits);
      }),
      RUNS,
    );
  });

  it('1-3: certified is within approved, disjoint from risk, and never longer', () => {
    fc.assert(
      fc.property(scenarioArb, (input) => {
        const p = progress(input);
        const risk = openRisk(input);
        expect(subtract(p.certified, p.approved)).toEqual([]);
        expect(intersect(p.certified, risk)).toEqual([]);
        expect(p.certifiedM).toBeLessThanOrEqual(p.approvedM);
        expect(p.certifiedM).toBeGreaterThanOrEqual(0);
        expect(p.approvedM).toBe(p.certifiedM + p.atRiskM);
      }),
      RUNS,
    );
  });

  it('4: duplicating every flag (new ids, same ranges and times) changes nothing', () => {
    fc.assert(
      fc.property(scenarioArb, (input) => {
        const copies = input.flags.map((f) => ({ ...f, id: `${f.id}-copy` }));
        expect(progress({ ...input, flags: [...input.flags, ...copies] })).toEqual(progress(input));
      }),
      RUNS,
    );
  });

  it('5: reordering the facts changes nothing', () => {
    fc.assert(
      fc.property(scenarioArb, (input) => {
        const reordered = {
          ...input,
          segments: [...input.segments].reverse(),
          revocations: [...input.revocations].reverse(),
          flags: [...input.flags].reverse(),
        };
        expect(progress(reordered)).toEqual(progress(input));
      }),
      RUNS,
    );
  });

  it('6: a flag outside approved coverage does not change certified progress', () => {
    fc.assert(
      fc.property(scenarioArb, timeArb, (input, raisedAt) => {
        const outside = flag('F-outside', input.layerId, U + 100, U + 300, raisedAt);
        expect(kmDone({ ...input, flags: [...input.flags, outside] })).toBe(kmDone(input));
      }),
      RUNS,
    );
  });

  it('7: revocations only affect their own segment, so a new approval always counts', () => {
    fc.assert(
      fc.property(scenarioArb, rangeArb, (input, range) => {
        const reapproval = {
          id: 'S-new',
          rfiId: 'R-new',
          layerId: input.layerId,
          range,
          approvedAt: 0,
        };
        const approved = effectiveApproved({ ...input, segments: [...input.segments, reapproval] });
        expect(subtract([range], approved)).toEqual([]);
      }),
      RUNS,
    );
  });

  it('8: results are deterministic', () => {
    fc.assert(
      fc.property(scenarioArb, (input) => {
        expect(progress(input)).toEqual(progress(input));
        expect(kmDone(input)).toBe(totalLength(certified(input)) / 1000);
      }),
      RUNS,
    );
  });
});

describe('domain entry point', () => {
  it('re-exports the coverage functions', () => {
    expect(domain.effectiveApproved).toBe(effectiveApproved);
    expect(domain.openRisk).toBe(openRisk);
    expect(domain.certified).toBe(certified);
    expect(domain.progress).toBe(progress);
    expect(domain.kmDone).toBe(kmDone);
  });
});
