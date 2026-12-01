// ARCHITECTURE §11 "Worked cascade" and §12 "Historical progress", executed
// step by step through the real planners and guards. Every event is computed
// by the domain functions (nothing below hand-writes a flag or revocation
// that the cascade should have produced), and every row of the §11 table
// and the §12 as-of table is checked, together with the invariants.
import { describe, expect, it } from 'vitest';
import {
  checkClearFlag,
  checkResolveByRevoke,
  flagRevocationRanges,
  revocationImpact,
  supersededFlags,
} from '../../../src/domain/cascade.js';
import { checkInvariants } from '../../../src/domain/invariants.js';
import { kmDone } from '../../../src/domain/coverage.js';
import { RULESETS, runRules } from '../../../src/domain/rules/index.js';
import { DomainError } from '../../../src/domain/errors.js';
import {
  L,
  LAYERS,
  T,
  applyPlan,
  approve,
  emptyState,
  maxRevisionInTree,
  r,
  resolveFlags,
  rfi,
  seg,
  setStatus,
} from './variantB.fixtures.js';

const km = (state, layerId, asOf = state.asOf) =>
  kmDone({
    layerId,
    asOf,
    segments: state.segments,
    revocations: state.revocations,
    flags: state.flags,
  });
const row = (state) => [L.GSB, L.WMM, L.DBM, L.BC].map((l) => km(state, l));
const invariantsOf = (state) => checkInvariants(state);
const approveRulesFor = (state, rfiId) => {
  const target = state.rfis.find((x) => x.id === rfiId);
  return runRules(RULESETS.approve, {
    ...state,
    pkg: { id: 1, code: 'PKG-1', startM: 0, endM: 20000 },
    layerId: target.layerId,
    range: target.range,
    rfiId,
  });
};
const flagSummary = (plan) => plan.flagsToRaise.map((f) => [f.rfiId, f.range.start, f.range.end]);

// ---------- T1-T4: the starting position ----------
// Embankment and Subgrade are approved underneath (so that GSB stands on
// certified ground); G1, W1, D1 approved; BC RFI B1 submitted.
let s = emptyState({
  asOf: T(4),
  rfis: [
    rfi('E1', L.EMBANKMENT, 'APPROVED', 10000, 10500, { serial: 1 }),
    rfi('S1', L.SUBGRADE, 'APPROVED', 10000, 10500, { serial: 1 }),
    rfi('G1', L.GSB, 'APPROVED', 10000, 10500, { serial: 7 }),
    rfi('W1', L.WMM, 'APPROVED', 10000, 10500, { serial: 3 }),
    rfi('D1', L.DBM, 'APPROVED', 10000, 10400, { serial: 2 }),
    rfi('B1', L.BC, 'SUBMITTED', 10000, 10400, { serial: 1 }),
  ],
  segments: [
    seg('S_E1', 'E1', L.EMBANKMENT, 10000, 10500, 0),
    seg('S_S1', 'S1', L.SUBGRADE, 10000, 10500, 0),
    seg('S_G1', 'G1', L.GSB, 10000, 10500, T(1)),
    seg('S_W1', 'W1', L.WMM, 10000, 10500, T(2)),
    seg('S_D1', 'D1', L.DBM, 10000, 10400, T(3)),
  ],
});
const at = {}; // state after each step, for the as-of replay
at[4] = s;

// ---------- T5: revoke G1 [10100,10300) after a failed lab test ----------
s = { ...s, asOf: T(5) };
const plan5 = revocationImpact({
  ...s,
  rfiId: 'G1',
  range: r(10100, 10300),
  revocationId: 'V1',
  maxRevisionInTree: maxRevisionInTree(s, 'G1'),
});
s = applyPlan(s, plan5, { reworkId: 'G1R1', flagIds: ['F1', 'F2', 'F3'] });
at[5] = s;

// ---------- T6: overlapping revocation refused; then revoke [10300,10450) ----------
s = { ...s, asOf: T(6) };
let refusalT6;
try {
  revocationImpact({
    ...s,
    rfiId: 'G1',
    range: r(10250, 10450),
    revocationId: 'V2x',
    maxRevisionInTree: 1,
  });
} catch (err) {
  refusalT6 = err;
}
const plan6 = revocationImpact({
  ...s,
  rfiId: 'G1',
  range: r(10300, 10450),
  revocationId: 'V2',
  maxRevisionInTree: maxRevisionInTree(s, 'G1'),
});
s = applyPlan(s, plan6, { reworkId: 'G1R2', flagIds: ['F4', 'F5', 'F6'] });
at[6] = s;

// ---------- T7: F1 resolved by REVOKE (the WMM on that stretch is removed) ----------
s = { ...s, asOf: T(7) };
const guardF1 = checkResolveByRevoke({ ...s, flagId: 'F1' });
const rangesF1 = flagRevocationRanges({ ...s, flagId: 'F1' });
const plan7 = revocationImpact({
  ...s,
  rfiId: 'W1',
  range: rangesF1[0],
  revocationId: 'V3',
  maxRevisionInTree: maxRevisionInTree(s, 'W1'),
  source: 'FLAG_RESOLUTION',
  sourceFlagId: 'F1',
});
s = applyPlan(s, plan7, { reworkId: 'W1R1', flagIds: ['F7', 'F8'] });
at[7] = s;

// ---------- T8: B1 rejected; its flags are superseded ----------
s = setStatus({ ...s, asOf: T(8) }, 'B1', 'REJECTED');
const superseded8 = supersededFlags(s);
s = resolveFlags(s, superseded8, 'SUPERSEDED');
at[8] = s;

// ---------- T9: F2 resolved by REVOKE on D1 ----------
s = { ...s, asOf: T(9) };
const guardF2 = checkResolveByRevoke({ ...s, flagId: 'F2' });
const plan9 = revocationImpact({
  ...s,
  rfiId: 'D1',
  range: flagRevocationRanges({ ...s, flagId: 'F2' })[0],
  revocationId: 'V4',
  maxRevisionInTree: maxRevisionInTree(s, 'D1'),
  source: 'FLAG_RESOLUTION',
  sourceFlagId: 'F2',
});
s = applyPlan(s, plan9, { reworkId: 'D1R1', flagIds: [] });
at[9] = s;

// ---------- T10: G1 rework R1 approved (re-approval) ----------
s = { ...s, asOf: T(10) };
const rulesG1R1 = approveRulesFor(s, 'G1R1');
s = approve(s, 'G1R1', 'S_G1R1');
at[10] = s;

// ---------- T11: W1 rework approved; F4 and F5 cannot be cleared yet ----------
s = { ...s, asOf: T(11) };
const rulesW1R1 = approveRulesFor(s, 'W1R1');
s = approve(s, 'W1R1', 'S_W1R1');
const clearF5atT11 = checkClearFlag({ ...s, flagId: 'F5', note: 'Re-inspected' });
const clearF4atT11 = checkClearFlag({ ...s, flagId: 'F4', note: 'Re-inspected' });
at[11] = s;

// ---------- T12: G1 rework R2 approved ----------
s = { ...s, asOf: T(12) };
const rulesG1R2 = approveRulesFor(s, 'G1R2');
s = approve(s, 'G1R2', 'S_G1R2');
at[12] = s;

// ---------- T13: F4 cleared (GSB certified again) ----------
s = { ...s, asOf: T(13) };
const clearF4NoNote = checkClearFlag({ ...s, flagId: 'F4', note: '  ' });
const clearF4 = checkClearFlag({ ...s, flagId: 'F4', note: 'GSB rework approved; WMM retested' });
s = resolveFlags(s, ['F4'], 'CLEARED');
at[13] = s;

// ---------- T14: F5 cleared (WMM certified again) ----------
s = { ...s, asOf: T(14) };
const clearF5 = checkClearFlag({ ...s, flagId: 'F5', note: 'WMM certified; DBM retested' });
s = resolveFlags(s, ['F5'], 'CLEARED');
at[14] = s;

// ===========================================================================
describe('§11 worked cascade, step by step', () => {
  it('T1-T4: GSB .500, WMM .500, DBM .400, BC 0', () => {
    expect(row(at[4])).toEqual([0.5, 0.5, 0.4, 0]);
  });

  describe('T5: revoke G1 [10100,10300)', () => {
    it("records one revocation of G1's approval segment", () => {
      expect(plan5.revocation).toEqual({
        id: 'V1',
        segmentId: 'S_G1',
        rfiId: 'G1',
        layerId: L.GSB,
        range: r(10100, 10300),
        revokedAt: T(5),
        source: 'LAB_TEST',
        sourceFlagId: null,
      });
    });

    it('leaves G1 PARTLY_APPROVED (approved metres remain)', () => {
      expect(plan5.rfiStatusAfter).toBe('PARTLY_APPROVED');
      expect(plan5.fullyRevoked).toBe(false);
    });

    it('plans the rework draft G1/R1 for exactly [10100,10300)', () => {
      expect(plan5.rework).toMatchObject({
        parentId: 'G1',
        rootId: 'G1',
        serial: 7,
        revision: 1,
        origin: 'REVOCATION_REWORK',
        originRevocationId: 'V1',
        status: 'DRAFT',
        range: r(10100, 10300),
      });
    });

    it('flags F1 (W1), F2 (D1) and F3 (B1) on [10100,10300), nearest layer first', () => {
      expect(flagSummary(plan5)).toEqual([
        ['W1', 10100, 10300],
        ['D1', 10100, 10300],
        ['B1', 10100, 10300],
      ]);
      expect(plan5.flagsToRaise.every((f) => f.revocationId === 'V1' && f.raisedAt === T(5))).toBe(
        true,
      );
    });

    it('previews the km impact on GSB and every layer above', () => {
      expect(
        plan5.kmImpactByLayer.map((x) => [x.layer, x.certifiedMBefore, x.certifiedMAfter]),
      ).toEqual([
        ['GSB', 500, 300],
        ['WMM', 500, 300],
        ['DBM', 400, 200],
        ['BC', 0, 0],
      ]);
    });

    it('row T5: .300 .300 .200 0', () => {
      expect(row(at[5])).toEqual([0.3, 0.3, 0.2, 0]);
    });
  });

  describe('T6: overlapping revocation refused, then [10300,10450)', () => {
    it('refuses [10250,10450): already revoked on 10+250 to 10+300', () => {
      expect(refusalT6).toBeInstanceOf(DomainError);
      expect(refusalT6.code).toBe('ALREADY_REVOKED');
      expect(refusalT6.message).toBe('GSB already revoked on 10+250 to 10+300');
    });

    it('flags F4 (W1 [10300,10450)), F5 (D1 [10300,10400)), F6 (B1 [10300,10400))', () => {
      expect(flagSummary(plan6)).toEqual([
        ['W1', 10300, 10450],
        ['D1', 10300, 10400],
        ['B1', 10300, 10400],
      ]);
    });

    it('plans rework G1/R2 (revision 2, after the tree maximum)', () => {
      expect(plan6.rework).toMatchObject({ revision: 2, parentId: 'G1', range: r(10300, 10450) });
    });

    it('row T6: .150 .150 .100 0', () => {
      expect(row(at[6])).toEqual([0.15, 0.15, 0.1, 0]);
    });
  });

  describe('T7: F1 resolved by REVOKE', () => {
    it('is allowed (W1 is approved) and revokes exactly [10100,10300)', () => {
      expect(guardF1).toEqual([]);
      expect(rangesF1).toEqual([r(10100, 10300)]);
      expect(plan7.revocation).toMatchObject({
        rfiId: 'W1',
        segmentId: 'S_W1',
        source: 'FLAG_RESOLUTION',
        sourceFlagId: 'F1',
      });
    });

    it('cascades: F7 on D1 [10100,10300) (duplicating F2) and F8 on B1', () => {
      expect(flagSummary(plan7)).toEqual([
        ['D1', 10100, 10300],
        ['B1', 10100, 10300],
      ]);
    });

    it('resolves F1 as REVOKED by V3 and keeps F4 open', () => {
      expect(plan7.flagsToResolve).toEqual([
        { flagId: 'F1', resolution: 'REVOKED', resolutionRevocationId: 'V3' },
      ]);
    });

    it('plans rework W1/R1 and W1 becomes PARTLY_APPROVED', () => {
      expect(plan7.rework).toMatchObject({ parentId: 'W1', revision: 1, range: r(10100, 10300) });
      expect(plan7.rfiStatusAfter).toBe('PARTLY_APPROVED');
    });

    it('row T7: .150 .150 .100 (union of F2 and F7, not -.100) 0', () => {
      expect(row(at[7])).toEqual([0.15, 0.15, 0.1, 0]);
    });
  });

  describe('T8: B1 rejected', () => {
    it('supersedes exactly F3, F6 and F8', () => {
      expect(superseded8).toEqual(['F3', 'F6', 'F8']);
    });

    it('row T8: .150 .150 .100 0', () => {
      expect(row(at[8])).toEqual([0.15, 0.15, 0.1, 0]);
    });
  });

  describe('T9: F2 resolved by REVOKE on D1', () => {
    it('is allowed and flags nothing above (B1 is no longer live)', () => {
      expect(guardF2).toEqual([]);
      expect(plan9.flagsToRaise).toEqual([]);
    });

    it('resolves F2 as REVOKED and supersedes F7 (no live metres left under it)', () => {
      expect(plan9.flagsToResolve).toEqual([
        { flagId: 'F2', resolution: 'REVOKED', resolutionRevocationId: 'V4' },
        { flagId: 'F7', resolution: 'SUPERSEDED' },
      ]);
    });

    it('row T9: .150 .150 .100 0', () => {
      expect(row(at[9])).toEqual([0.15, 0.15, 0.1, 0]);
    });
  });

  describe('T10: G1 rework R1 approved (re-approval)', () => {
    it('passes the approval rules', () => {
      expect(rulesG1R1).toEqual([]);
    });

    it('row T10: .350 .150 .100 0', () => {
      expect(row(at[10])).toEqual([0.35, 0.15, 0.1, 0]);
    });
  });

  describe('T11: W1 rework approved', () => {
    it('passes the approval rules (GSB certified there since T10)', () => {
      expect(rulesW1R1).toEqual([]);
    });

    it('row T11: .350 .350 .100 0', () => {
      expect(row(at[11])).toEqual([0.35, 0.35, 0.1, 0]);
    });

    it("T11': clearing F5 is refused because WMM is at risk on 10+300 to 10+400", () => {
      expect(clearF5atT11).toEqual([
        {
          code: 'CLEAR_GUARD',
          message: 'Cannot clear: WMM approval at risk on 10+300 to 10+400',
          details: {
            layer: 'WMM',
            affected: [r(10300, 10400)],
            missing: [],
            atRisk: [r(10300, 10400)],
          },
        },
      ]);
    });

    it('clearing F4 is refused too: GSB is not yet approved on 10+300 to 10+450', () => {
      expect(clearF4atT11.map((v) => v.message)).toEqual([
        'Cannot clear: GSB not approved on 10+300 to 10+450',
      ]);
    });
  });

  describe('T12: G1 rework R2 approved', () => {
    it('passes the approval rules', () => {
      expect(rulesG1R2).toEqual([]);
    });

    it('row T12: .500 .350 .100 0', () => {
      expect(row(at[12])).toEqual([0.5, 0.35, 0.1, 0]);
    });
  });

  describe('T13: F4 cleared', () => {
    it('needs an engineer note', () => {
      expect(clearF4NoNote.map((v) => v.message)).toEqual([
        'An engineer note is required to clear a risk flag',
      ]);
    });

    it('is allowed with a note now that GSB is certified', () => {
      expect(clearF4).toEqual([]);
    });

    it('row T13: .500 .500 .100 0', () => {
      expect(row(at[13])).toEqual([0.5, 0.5, 0.1, 0]);
    });
  });

  describe('T14: F5 cleared', () => {
    it('is allowed now that WMM is certified', () => {
      expect(clearF5).toEqual([]);
    });

    it('row T14: .500 .500 .200 0', () => {
      expect(row(at[14])).toEqual([0.5, 0.5, 0.2, 0]);
    });
  });

  it.each([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])('every invariant holds after T%i', (n) => {
    expect(invariantsOf(at[n])).toEqual([]);
  });
});

describe('§12 historical progress from the final facts', () => {
  // [T, GSB, WMM, DBM] exactly as printed in §12; later events never change them
  it.each([
    [4, 0.5, 0.5, 0.4],
    [5, 0.3, 0.3, 0.2],
    [12, 0.5, 0.35, 0.1],
    [13, 0.5, 0.5, 0.1],
  ])('as of T%i: GSB %f, WMM %f, DBM %f', (n, gsb, wmm, dbm) => {
    expect([L.GSB, L.WMM, L.DBM].map((l) => km(s, l, T(n)))).toEqual([gsb, wmm, dbm]);
  });

  it('replaying every step from the final facts reproduces every §11 row', () => {
    for (const n of [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]) {
      expect([L.GSB, L.WMM, L.DBM, L.BC].map((l) => km(s, l, T(n)))).toEqual(row(at[n]));
    }
  });

  it('the revocation history is intact: four revocations, never edited', () => {
    expect(s.revocations.map((v) => [v.id, v.segmentId, v.range.start, v.range.end])).toEqual([
      ['V1', 'S_G1', 10100, 10300],
      ['V2', 'S_G1', 10300, 10450],
      ['V3', 'S_W1', 10100, 10300],
      ['V4', 'S_D1', 10100, 10300],
    ]);
  });

  it('the layers are the six PDF layers', () => {
    expect(LAYERS.map((l) => l.code)).toEqual([
      'EMBANKMENT',
      'SUBGRADE',
      'GSB',
      'WMM',
      'DBM',
      'BC',
    ]);
  });
});
