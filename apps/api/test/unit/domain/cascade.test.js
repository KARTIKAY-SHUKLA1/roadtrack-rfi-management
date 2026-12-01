import { describe, expect, it } from 'vitest';
import {
  checkClearFlag,
  checkResolveByRevoke,
  flagRevocationRanges,
  revocationImpact,
  supersededFlags,
} from '../../../src/domain/cascade.js';
import { DomainError } from '../../../src/domain/errors.js';
import * as domain from '../../../src/domain/index.js';
import { L, T, emptyState, flag, r, rfi, seg } from './variantB.fixtures.js';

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

// GSB G approved on [10000,10500); a WMM, DBM and BC stack above it.
const base = (extraRfis = [], extraSegments = [], over = {}) =>
  emptyState({
    asOf: T(5),
    rfis: [
      rfi('S', L.SUBGRADE, 'APPROVED', 9000, 12000, { serial: 1 }),
      rfi('G', L.GSB, 'APPROVED', 10000, 10500, { serial: 1 }),
      ...extraRfis,
    ],
    segments: [
      seg('sS', 'S', L.SUBGRADE, 9000, 12000, 0),
      seg('sG', 'G', L.GSB, 10000, 10500, T(1)),
      ...extraSegments,
    ],
    ...over,
  });
const revoke = (state, range, over = {}) =>
  revocationImpact({
    ...state,
    rfiId: 'G',
    range,
    revocationId: 'V',
    maxRevisionInTree: 0,
    ...over,
  });

describe('revocationImpact: which RFIs are flagged', () => {
  it('flags only live RFIs on layers above, with exactly X ∩ live range', () => {
    const state = base(
      [
        rfi('Wa', L.WMM, 'APPROVED', 10000, 10200),
        rfi('Wo', L.WMM, 'SCHEDULED', 10200, 10500),
        rfi('Dx', L.DBM, 'INSPECTED', 10050, 10150),
      ],
      [seg('sWa', 'Wa', L.WMM, 10000, 10200, T(2))],
    );
    const plan = revoke(state, r(10100, 10400));
    expect(plan.flagsToRaise.map((f) => [f.rfiId, f.range])).toEqual([
      ['Wa', r(10100, 10200)],
      ['Wo', r(10200, 10400)],
      ['Dx', r(10100, 10150)],
    ]);
  });

  it.each(['DRAFT', 'REJECTED', 'REVOKED'])('a %s RFI above is never flagged', (status) => {
    const plan = revoke(base([rfi('W', L.WMM, status, 10000, 10500)]), r(10000, 10500));
    expect(plan.flagsToRaise).toEqual([]);
  });

  it.each(['SUBMITTED', 'SCHEDULED', 'INSPECTED'])(
    'an open %s RFI is flagged on its requested range',
    (status) => {
      const plan = revoke(base([rfi('W', L.WMM, status, 10300, 10700)]), r(10000, 10500));
      expect(plan.flagsToRaise.map((f) => f.range)).toEqual([r(10300, 10500)]);
    },
  );

  it('RFIs on the same or lower layers are never flagged', () => {
    const plan = revoke(base([rfi('G2', L.GSB, 'SUBMITTED', 10500, 10700)]), r(10000, 10500));
    expect(plan.flagsToRaise).toEqual([]);
  });

  it('RFIs that only touch X (half-open) or lie outside it are not flagged', () => {
    const plan = revoke(
      base([
        rfi('W1', L.WMM, 'SUBMITTED', 10000, 10100),
        rfi('W2', L.WMM, 'SUBMITTED', 10300, 10500),
      ]),
      r(10100, 10300),
    );
    expect(plan.flagsToRaise).toEqual([]);
  });

  it('an approved RFI is flagged on its EFFECTIVE approval only, one flag per piece', () => {
    // W's approval has a revoked hole [10200,10300); X spans it: two pieces
    const state = base(
      [rfi('W', L.WMM, 'PARTLY_APPROVED', 10000, 10500)],
      [seg('sW', 'W', L.WMM, 10000, 10500, T(2))],
      {
        revocations: [
          {
            id: 'Vw',
            segmentId: 'sW',
            rfiId: 'W',
            layerId: L.WMM,
            range: r(10200, 10300),
            revokedAt: T(3),
          },
        ],
      },
    );
    const plan = revoke(state, r(10100, 10400));
    expect(plan.flagsToRaise.map((f) => f.range)).toEqual([r(10100, 10200), r(10300, 10400)]);
  });

  it('flags every layer above, not just the next one', () => {
    const plan = revoke(
      base([
        rfi('W', L.WMM, 'SUBMITTED', 10000, 10500),
        rfi('D', L.DBM, 'SUBMITTED', 10000, 10500),
        rfi('B', L.BC, 'SUBMITTED', 10000, 10500),
      ]),
      r(10000, 10100),
    );
    expect(plan.flagsToRaise.map((f) => f.layerId)).toEqual([L.WMM, L.DBM, L.BC]);
  });
});

describe('revocationImpact: drafts in the impact preview (U-10)', () => {
  it('lists overlapping drafts above, with the overlap and the reason, but never flags them', () => {
    const plan = revoke(
      base([rfi('Wd', L.WMM, 'DRAFT', 10400, 10800), rfi('Dd', L.DBM, 'DRAFT', 9000, 10200)]),
      r(10100, 10500),
    );
    expect(plan.flagsToRaise).toEqual([]);
    expect(plan.affectedDrafts).toEqual([
      {
        rfiId: 'Wd',
        layerId: L.WMM,
        overlap: r(10400, 10500),
        message: 'Submission will be refused until GSB is re-certified on 10+400 to 10+500',
      },
      {
        rfiId: 'Dd',
        layerId: L.DBM,
        overlap: r(10100, 10200),
        message: 'Submission will be refused until WMM is re-certified on 10+100 to 10+200',
      },
    ]);
  });

  it('ignores drafts that do not overlap X, and drafts on the same layer', () => {
    const plan = revoke(
      base([rfi('Wd', L.WMM, 'DRAFT', 10500, 10800), rfi('Gd', L.GSB, 'DRAFT', 10500, 10600)]),
      r(10000, 10500),
    );
    expect(plan.affectedDrafts).toEqual([]);
  });
});

describe('revocationImpact: the revoked RFI', () => {
  it('a full revocation makes the RFI REVOKED', () => {
    const plan = revoke(base(), r(10000, 10500));
    expect(plan.fullyRevoked).toBe(true);
    expect(plan.rfiStatusAfter).toBe('REVOKED');
  });

  it('a prefix, suffix or middle revocation leaves it PARTLY_APPROVED', () => {
    for (const x of [r(10000, 10100), r(10400, 10500), r(10200, 10300)]) {
      expect(revoke(base(), x).rfiStatusAfter).toBe('PARTLY_APPROVED');
    }
  });

  it('plans a rework draft for exactly X, numbered after the tree maximum', () => {
    const plan = revoke(base(), r(10200, 10300), { maxRevisionInTree: 4 });
    expect(plan.rework).toMatchObject({
      parentId: 'G',
      rootId: 'G',
      revision: 5,
      origin: 'REVOCATION_REWORK',
      originRevocationId: 'V',
      status: 'DRAFT',
      range: r(10200, 10300),
    });
  });

  it("supersedes the RFI's own open flags that no longer cover live metres, keeps the others", () => {
    const state = base([], [], {
      flags: [
        flag('Fgone', 'G', L.GSB, 10000, 10100, T(2)),
        flag('Fpart', 'G', L.GSB, 10050, 10250, T(2)),
        flag('Fdone', 'G', L.GSB, 10000, 10100, T(2), T(3)),
      ],
    });
    const plan = revoke(state, r(10000, 10200));
    expect(plan.flagsToResolve).toEqual([{ flagId: 'Fgone', resolution: 'SUPERSEDED' }]);
  });

  it('the km impact covers the revoked layer and every layer above, not below', () => {
    const plan = revoke(base(), r(10000, 10100));
    expect(plan.kmImpactByLayer.map((x) => x.layer)).toEqual(['GSB', 'WMM', 'DBM', 'BC']);
    expect(plan.kmImpactByLayer[0]).toEqual({
      layerId: L.GSB,
      layer: 'GSB',
      certifiedMBefore: 500,
      certifiedMAfter: 400,
      deltaM: -100,
    });
  });
});

describe('revocationImpact: refused revocations', () => {
  it.each([
    ['an unknown RFI', { rfiId: 'nope' }, 'VALIDATION', /Unknown RFI "nope"/],
    ['an RFI without approval', { rfiId: 'W' }, 'VALIDATION', /no approval to revoke/],
    ['an invalid range', { range: r(10100, 10100) }, 'INVALID_RANGE', /not a valid range/],
    [
      'a range outside the approval',
      { range: r(10400, 10600) },
      'VALIDATION',
      /outside on 10\+500 to 10\+600/,
    ],
    ['a missing revocationId', { revocationId: '' }, 'VALIDATION', /revocationId/],
    ['an unknown source', { source: 'MANUAL' }, 'VALIDATION', /Unknown revocation source/],
    [
      'a lab-test revocation with a source flag',
      { sourceFlagId: 'F' },
      'VALIDATION',
      /no sourceFlagId/,
    ],
    [
      'a flag revocation without its flag',
      { source: 'FLAG_RESOLUTION' },
      'VALIDATION',
      /needs the id of its flag/,
    ],
  ])('%s', (_label, over, code, message) => {
    const state = base([rfi('W', L.WMM, 'SUBMITTED', 10000, 10500)]);
    const err = errorOf(() => revoke(state, r(10100, 10200), over));
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(code);
    expect(err.message).toMatch(message);
  });

  it('refuses metres already revoked, naming them (ALREADY_REVOKED)', () => {
    const state = base([], [], {
      revocations: [
        {
          id: 'V0',
          segmentId: 'sG',
          rfiId: 'G',
          layerId: L.GSB,
          range: r(10100, 10200),
          revokedAt: T(2),
        },
      ],
    });
    const err = errorOf(() => revoke(state, r(10150, 10300)));
    expect(err.code).toBe('ALREADY_REVOKED');
    expect(err.message).toBe('GSB already revoked on 10+150 to 10+200');
    expect(err.details).toEqual({ alreadyRevoked: [r(10150, 10200)] });
  });

  it('refuses reusing a revocation id', () => {
    const state = base([], [], {
      revocations: [
        {
          id: 'V',
          segmentId: 'sG',
          rfiId: 'G',
          layerId: L.GSB,
          range: r(10400, 10500),
          revokedAt: T(2),
        },
      ],
    });
    expect(errorOf(() => revoke(state, r(10000, 10100))).message).toMatch(/already used/);
  });

  it('checks the source flag of a flag-resolution revocation', () => {
    const state = base(
      [rfi('W', L.WMM, 'APPROVED', 10000, 10500)],
      [seg('sW', 'W', L.WMM, 10000, 10500, T(2))],
      {
        flags: [
          flag('Fw', 'W', L.WMM, 10000, 10100, T(3)),
          flag('Fg', 'G', L.GSB, 10000, 10100, T(3), T(4)),
        ],
      },
    );
    const viaFlag = (sourceFlagId, range = r(10000, 10100)) =>
      revocationImpact({
        ...state,
        rfiId: 'G',
        range,
        revocationId: 'V',
        maxRevisionInTree: 0,
        source: 'FLAG_RESOLUTION',
        sourceFlagId,
      });
    expect(errorOf(() => viaFlag('Fw')).message).toMatch(/belongs to another RFI/);
    expect(errorOf(() => viaFlag('Fg')).message).toMatch(/not open/);
  });

  it('a flag-resolution revocation must lie within its flag', () => {
    const state = base([], [], { flags: [flag('Fg', 'G', L.GSB, 10000, 10100, T(3))] });
    const err = errorOf(() =>
      revocationImpact({
        ...state,
        rfiId: 'G',
        range: r(10000, 10200),
        revocationId: 'V',
        maxRevisionInTree: 0,
        source: 'FLAG_RESOLUTION',
        sourceFlagId: 'Fg',
      }),
    );
    expect(err.message).toMatch(/within its flag/);
  });
});

describe('revocationImpact: purity', () => {
  it('does not mutate the state and returns frozen results', () => {
    const state = deepFreeze(base([rfi('W', L.WMM, 'SUBMITTED', 10000, 10500)]));
    const snapshot = JSON.stringify(state);
    const plan = revoke(state, r(10100, 10200));
    expect(JSON.stringify(state)).toBe(snapshot);
    for (const part of [
      plan,
      plan.revocation,
      plan.rework,
      plan.flagsToRaise,
      plan.kmImpactByLayer,
    ]) {
      expect(Object.isFrozen(part)).toBe(true);
    }
  });

  it('is deterministic and independent of the order of the facts', () => {
    const state = base([
      rfi('W2', L.WMM, 'SUBMITTED', 10300, 10500),
      rfi('D', L.DBM, 'SUBMITTED', 10000, 10500),
      rfi('W1', L.WMM, 'SUBMITTED', 10000, 10300),
    ]);
    const reversed = {
      ...state,
      rfis: [...state.rfis].reverse(),
      segments: [...state.segments].reverse(),
    };
    expect(revoke(reversed, r(10000, 10500))).toEqual(revoke(state, r(10000, 10500)));
  });
});

describe('supersededFlags', () => {
  it('supersedes flags of RFIs that are no longer live', () => {
    const state = base([rfi('W', L.WMM, 'REJECTED', 10000, 10500)], [], {
      flags: [flag('F', 'W', L.WMM, 10000, 10100, T(2))],
    });
    expect(supersededFlags(state)).toEqual(['F']);
  });

  it('after a partial approval, flags wholly in the leftover are superseded; overlapping ones stay', () => {
    // W [10000,10500) partly approved on [10000,10200); leftovers became new revisions
    const state = base(
      [rfi('W', L.WMM, 'PARTLY_APPROVED', 10000, 10500)],
      [seg('sW', 'W', L.WMM, 10000, 10200, T(3))],
      {
        flags: [
          flag('Fleft', 'W', L.WMM, 10300, 10400, T(2)),
          flag('Fboth', 'W', L.WMM, 10100, 10300, T(2)),
        ],
      },
    );
    expect(supersededFlags(state)).toEqual(['Fleft']);
  });

  it('ignores flags already resolved and flags raised after asOf', () => {
    const state = base([rfi('W', L.WMM, 'REJECTED', 10000, 10500)], [], {
      flags: [
        flag('Fold', 'W', L.WMM, 10000, 10100, T(1), T(2)),
        flag('Ffuture', 'W', L.WMM, 10000, 10100, T(9)),
      ],
    });
    expect(supersededFlags(state)).toEqual([]);
  });
});

describe('checkClearFlag', () => {
  const stack = (overFlags, gsbFlags = []) =>
    base([rfi('W', L.WMM, 'APPROVED', 10000, 10500)], [seg('sW', 'W', L.WMM, 10000, 10500, T(2))], {
      flags: [...overFlags, ...gsbFlags],
    });

  it('allows clearing when the lower layer is certified over flag ∩ live range and a note is given', () => {
    const state = stack([flag('F', 'W', L.WMM, 10100, 10300, T(3))]);
    expect(checkClearFlag({ ...state, flagId: 'F', note: 'Retested' })).toEqual([]);
  });

  it('refuses when the lower layer is at risk there (CLEAR_GUARD)', () => {
    const state = stack(
      [flag('F', 'W', L.WMM, 10100, 10300, T(3))],
      [flag('Fg', 'G', L.GSB, 10200, 10300, T(3))],
    );
    const [v] = checkClearFlag({ ...state, flagId: 'F', note: 'n' });
    expect(v.code).toBe('CLEAR_GUARD');
    expect(v.message).toBe('Cannot clear: GSB approval at risk on 10+200 to 10+300');
  });

  it('refuses when the lower layer is not approved there, before recertification', () => {
    const state = {
      ...stack([flag('F', 'W', L.WMM, 10100, 10300, T(3))]),
      revocations: [
        {
          id: 'Vg',
          segmentId: 'sG',
          rfiId: 'G',
          layerId: L.GSB,
          range: r(10100, 10300),
          revokedAt: T(3),
        },
      ],
    };
    expect(checkClearFlag({ ...state, flagId: 'F', note: 'n' }).map((v) => v.message)).toEqual([
      'Cannot clear: GSB not approved on 10+100 to 10+300',
    ]);
  });

  it('reports a missing note and the certification problem together', () => {
    const state = stack(
      [flag('F', 'W', L.WMM, 10100, 10300, T(3))],
      [flag('Fg', 'G', L.GSB, 10100, 10300, T(3))],
    );
    expect(checkClearFlag({ ...state, flagId: 'F' }).map((v) => v.code)).toEqual([
      'VALIDATION',
      'CLEAR_GUARD',
    ]);
  });

  it('only checks the live part of the flag', () => {
    // W's approval is revoked on [10200,10300); GSB is uncertified there too,
    // but that part of the flag is no longer live, so it does not block clearing
    const state = {
      ...stack([flag('F', 'W', L.WMM, 10100, 10300, T(3))]),
      revocations: [
        {
          id: 'Vw',
          segmentId: 'sW',
          rfiId: 'W',
          layerId: L.WMM,
          range: r(10200, 10300),
          revokedAt: T(3),
        },
        {
          id: 'Vg',
          segmentId: 'sG',
          rfiId: 'G',
          layerId: L.GSB,
          range: r(10200, 10300),
          revokedAt: T(3),
        },
      ],
    };
    expect(checkClearFlag({ ...state, flagId: 'F', note: 'n' })).toEqual([]);
  });

  it('refuses a flag that is not open, and throws for an unknown flag', () => {
    const state = stack([flag('F', 'W', L.WMM, 10100, 10300, T(1), T(2))]);
    expect(checkClearFlag({ ...state, flagId: 'F', note: 'n' }).map((v) => v.message)).toEqual([
      'Risk flag "F" is not open',
    ]);
    expect(errorOf(() => checkClearFlag({ ...state, flagId: 'X', note: 'n' })).code).toBe(
      'VALIDATION',
    );
  });
});

describe('checkResolveByRevoke and flagRevocationRanges', () => {
  it('flags on open RFIs cannot be resolved by REVOKE (U4)', () => {
    const state = base([rfi('W', L.WMM, 'SCHEDULED', 10000, 10500)], [], {
      flags: [flag('F', 'W', L.WMM, 10100, 10300, T(3))],
    });
    const [v] = checkResolveByRevoke({ ...state, flagId: 'F' });
    expect(v.code).toBe('INVALID_TRANSITION');
    expect(v.message).toBe('Only approved RFIs can be revoked; RFI "W" is SCHEDULED');
  });

  it('refuses a flag with no approved metres left under it', () => {
    const state = base(
      [rfi('W', L.WMM, 'PARTLY_APPROVED', 10000, 10500)],
      [seg('sW', 'W', L.WMM, 10000, 10200, T(2))],
      { flags: [flag('F', 'W', L.WMM, 10300, 10400, T(3))] },
    );
    expect(checkResolveByRevoke({ ...state, flagId: 'F' })[0].message).toMatch(
      /no longer covers approved work/,
    );
  });

  it('the stretches to revoke are flag ∩ effective approval', () => {
    const state = base(
      [rfi('W', L.WMM, 'APPROVED', 10000, 10500)],
      [seg('sW', 'W', L.WMM, 10000, 10400, T(2))],
      { flags: [flag('F', 'W', L.WMM, 10300, 10500, T(3))] },
    );
    expect(checkResolveByRevoke({ ...state, flagId: 'F' })).toEqual([]);
    expect(flagRevocationRanges({ ...state, flagId: 'F' })).toEqual([r(10300, 10400)]);
  });
});

describe('as-of boundary: a flag resolved exactly at asOf is closed', () => {
  // W is approved over certified GSB; F was raised at T(3) and resolved at
  // exactly T(5) = asOf. At T(5) every guard must treat F as closed.
  const atBoundary = base(
    [rfi('W', L.WMM, 'APPROVED', 10000, 10500)],
    [seg('sW', 'W', L.WMM, 10000, 10500, T(2))],
    { flags: [flag('F', 'W', L.WMM, 10100, 10300, T(3), T(5))] },
  );

  it('cannot be cleared again', () => {
    expect(checkClearFlag({ ...atBoundary, flagId: 'F', note: 'n' }).map((v) => v.message)).toEqual(
      ['Risk flag "F" is not open'],
    );
  });

  it('cannot be resolved by REVOKE', () => {
    expect(checkResolveByRevoke({ ...atBoundary, flagId: 'F' }).map((v) => v.message)).toEqual([
      'Risk flag "F" is not open',
    ]);
  });

  it('is not superseded again', () => {
    expect(supersededFlags(setStatusTo(atBoundary, 'W', 'REJECTED'))).toEqual([]);
  });

  it('cannot be the source of a flag-resolution revocation', () => {
    const err = errorOf(() =>
      revocationImpact({
        ...atBoundary,
        rfiId: 'W',
        range: r(10100, 10300),
        revocationId: 'V',
        maxRevisionInTree: 0,
        source: 'FLAG_RESOLUTION',
        sourceFlagId: 'F',
      }),
    );
    expect(err.message).toMatch(/not open/);
  });

  it("is not among a revoked RFI's flags to resolve", () => {
    const plan = revocationImpact({
      ...atBoundary,
      rfiId: 'W',
      range: r(10000, 10500),
      revocationId: 'V',
      maxRevisionInTree: 0,
    });
    expect(plan.flagsToResolve).toEqual([]);
  });

  it('one millisecond earlier it was still open', () => {
    const before = { ...atBoundary, asOf: T(5) - 1 };
    expect(checkResolveByRevoke({ ...before, flagId: 'F' })).toEqual([]);
  });
});

function setStatusTo(state, rfiId, status) {
  return { ...state, rfis: state.rfis.map((x) => (x.id === rfiId ? { ...x, status } : x)) };
}

describe('state validation', () => {
  it.each([
    ['no state', undefined, /state object/],
    ['missing rfis', { ...base(), rfis: undefined }, /rfis must be an array/],
    ['duplicate RFI ids', { ...base(), rfis: [...base().rfis, base().rfis[0]] }, /repeated/],
    ['RFI on unknown layer', { ...base(), rfis: [rfi('X', 99, 'DRAFT', 0, 1)] }, /unknown layer/],
    [
      'segment of unknown RFI',
      { ...base(), segments: [seg('s', 'ghost', L.GSB, 0, 1, 0)] },
      /unknown RFI/,
    ],
    [
      'two approvals for one RFI',
      { ...base(), segments: [...base().segments, seg('sG2', 'G', L.GSB, 0, 1, 0)] },
      /more than one approval/,
    ],
  ])('%s is refused', (_label, state, message) => {
    const err = errorOf(() => supersededFlags(state));
    expect(err.code).toBe('VALIDATION');
    expect(err.message).toMatch(message);
  });
});

describe('state validation: RFIs, segments and flags', () => {
  it.each([
    [
      'an RFI without an id',
      (st) => ({ ...st, rfis: [...st.rfis, { ...rfi('X', L.GSB, 'DRAFT', 0, 10), id: '' }] }),
      /needs a text id/,
    ],
    ['a null RFI', (st) => ({ ...st, rfis: [...st.rfis, null] }), /needs a text id/],
    [
      'an RFI with an invalid range',
      (st) => ({ ...st, rfis: [...st.rfis, rfi('X', L.GSB, 'DRAFT', 5, 5)] }),
      /"X" has an invalid range/,
    ],
    [
      'a segment on a different layer than its RFI',
      (st) => ({
        ...st,
        rfis: [...st.rfis, rfi('X', L.GSB, 'APPROVED', 0, 10)],
        segments: [...st.segments, seg('sX', 'X', L.WMM, 0, 10, 0)],
      }),
      /different layer than its RFI/,
    ],
  ])('refuses %s', (_label, change, message) => {
    const err = errorOf(() => supersededFlags(change(base())));
    expect(err.code).toBe('VALIDATION');
    expect(err.message).toMatch(message);
  });

  it('refuses an APPROVED RFI that has no approval segment when its live range is needed', () => {
    const state = base([rfi('W', L.WMM, 'APPROVED', 10000, 10500)], [], {
      flags: [flag('F', 'W', L.WMM, 10000, 10100, T(2))],
    });
    expect(errorOf(() => supersededFlags(state)).message).toBe(
      'RFI "W" is APPROVED but has no approval segment',
    );
  });

  it.each([
    ['supersededFlags', (st) => supersededFlags(st)],
    ['checkClearFlag', (st) => checkClearFlag({ ...st, flagId: 'F', note: 'n' })],
    ['checkResolveByRevoke', (st) => checkResolveByRevoke({ ...st, flagId: 'F' })],
    ['flagRevocationRanges', (st) => flagRevocationRanges({ ...st, flagId: 'F' })],
  ])('%s refuses a flag that refers to an unknown RFI', (_label, call) => {
    const state = base([], [], { flags: [flag('F', 'ghost', L.WMM, 10000, 10100, T(2))] });
    expect(errorOf(() => call(state)).message).toBe('Risk flag "F" refers to an unknown RFI');
  });
});

describe('deterministic ordering of equal chainage', () => {
  it('flags starting at the same metre on the same layer are ordered by RFI id', () => {
    const rfis = [
      rfi('Wc', L.WMM, 'SUBMITTED', 10000, 10100),
      rfi('Wa', L.WMM, 'SUBMITTED', 10000, 10200),
      rfi('Wb', L.WMM, 'SUBMITTED', 10000, 10300),
    ];
    for (const order of [rfis, [...rfis].reverse()]) {
      const plan = revoke(base(order), r(10000, 10500));
      expect(plan.flagsToRaise.map((f) => f.rfiId)).toEqual(['Wa', 'Wb', 'Wc']);
    }
  });
});

describe('deterministic ordering of affected drafts', () => {
  it('drafts on the same layer are ordered by chainage, then by RFI id', () => {
    const drafts = [
      rfi('Wz', L.WMM, 'DRAFT', 10300, 10400),
      rfi('Wb', L.WMM, 'DRAFT', 10100, 10200),
      rfi('Wa', L.WMM, 'DRAFT', 10100, 10150),
      rfi('Dd', L.DBM, 'DRAFT', 10000, 10100),
    ];
    for (const order of [drafts, [...drafts].reverse()]) {
      const plan = revoke(base(order), r(10000, 10500));
      expect(plan.affectedDrafts.map((d) => d.rfiId)).toEqual(['Wa', 'Wb', 'Wz', 'Dd']);
    }
  });
});

describe('checkClearFlag: nothing left to protect', () => {
  it('a flag with no live metres left only needs the note (it would normally be superseded)', () => {
    const state = base(
      [rfi('W', L.WMM, 'PARTLY_APPROVED', 10000, 10500)],
      [seg('sW', 'W', L.WMM, 10000, 10200, T(2))],
      { flags: [flag('F', 'W', L.WMM, 10300, 10400, T(3))] },
    );
    expect(checkClearFlag({ ...state, flagId: 'F', note: 'n' })).toEqual([]);
  });

  it('a flag on the bottom layer has no lower layer to check', () => {
    const state = emptyState({
      asOf: T(5),
      rfis: [rfi('E', L.EMBANKMENT, 'SUBMITTED', 0, 100)],
      flags: [flag('F', 'E', L.EMBANKMENT, 0, 100, T(1))],
    });
    expect(checkClearFlag({ ...state, flagId: 'F', note: 'n' })).toEqual([]);
  });
});

describe('domain entry point', () => {
  it('re-exports the cascade functions', () => {
    expect(domain.revocationImpact).toBe(revocationImpact);
    expect(domain.supersededFlags).toBe(supersededFlags);
    expect(domain.checkClearFlag).toBe(checkClearFlag);
    expect(domain.checkResolveByRevoke).toBe(checkResolveByRevoke);
    expect(domain.flagRevocationRanges).toBe(flagRevocationRanges);
  });
});
