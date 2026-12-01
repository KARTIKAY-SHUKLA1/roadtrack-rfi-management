import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ERROR_CODES, STRIP_STATUS } from '@roadtrack/shared';
import { STRIP_PRIORITY, paintRanges, paintStrip } from '../../../src/domain/paint.js';
import { DomainError } from '../../../src/domain/errors.js';
import * as domain from '../../../src/domain/index.js';
import { L, LAYERS, T, flag, r, rfi, seg } from './variantB.fixtures.js';

// The precedence as written in ARCHITECTURE §10 / BR-43, with the REVOKED vs
// AT_RISK tie resolved as REVOKED first (see paint.js). Tests use this list,
// not the implementation's constant.
const PRECEDENCE = ['REVOKED', 'AT_RISK', 'APPROVED', 'UNDER_INSPECTION', 'REJECTED'];
const PKG = { id: 1, code: 'PKG-1', startM: 0, endM: 20000 };

const s = (start, end, status) => ({ range: r(start, end), status });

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
// paintRanges: the priority painter
// ===========================================================================
describe('STRIP_PRIORITY', () => {
  it('is BR-43 with REVOKED before AT_RISK, NOT_STARTED last, every status once', () => {
    expect(STRIP_PRIORITY).toEqual([...PRECEDENCE, 'NOT_STARTED']);
    expect(new Set(STRIP_PRIORITY)).toEqual(new Set(Object.values(STRIP_STATUS)));
    expect(Object.isFrozen(STRIP_PRIORITY)).toBe(true);
  });
});

describe('paintRanges', () => {
  const extent = r(0, 1000);

  it('paints an extent with no facts entirely NOT_STARTED', () => {
    expect(paintRanges(extent, {})).toEqual([s(0, 1000, 'NOT_STARTED')]);
  });

  it.each(PRECEDENCE)('paints a lone %s stretch with exact boundaries', (status) => {
    expect(paintRanges(extent, { [status]: [r(200, 300)] })).toEqual([
      s(0, 200, 'NOT_STARTED'),
      s(200, 300, status),
      s(300, 1000, 'NOT_STARTED'),
    ]);
  });

  // every ordered pair (higher, lower) of the precedence, overlapping on [400,600)
  const pairs = PRECEDENCE.flatMap((hi, i) => PRECEDENCE.slice(i + 1).map((lo) => [hi, lo]));
  it.each(pairs)('%s wins over %s where they overlap', (hi, lo) => {
    expect(paintRanges(extent, { [hi]: [r(400, 600)], [lo]: [r(300, 700)] })).toEqual([
      s(0, 300, 'NOT_STARTED'),
      s(300, 400, lo),
      s(400, 600, hi),
      s(600, 700, lo),
      s(700, 1000, 'NOT_STARTED'),
    ]);
  });

  it('REVOKED wins over AT_RISK on the same metres', () => {
    expect(paintRanges(r(0, 100), { AT_RISK: [r(0, 100)], REVOKED: [r(0, 100)] })).toEqual([
      s(0, 100, 'REVOKED'),
    ]);
  });

  it('merges touching and overlapping ranges of the same status into one segment', () => {
    expect(paintRanges(extent, { APPROVED: [r(0, 100), r(100, 250), r(200, 400)] })).toEqual([
      s(0, 400, 'APPROVED'),
      s(400, 1000, 'NOT_STARTED'),
    ]);
  });

  it('keeps touching segments of different statuses apart at the exact metre', () => {
    expect(paintRanges(extent, { APPROVED: [r(0, 100)], REJECTED: [r(100, 200)] })).toEqual([
      s(0, 100, 'APPROVED'),
      s(100, 200, 'REJECTED'),
      s(200, 1000, 'NOT_STARTED'),
    ]);
  });

  it('re-joins a lower status split around a higher one into separate segments', () => {
    expect(
      paintRanges(extent, { APPROVED: [r(0, 1000)], AT_RISK: [r(100, 200), r(500, 600)] }),
    ).toEqual([
      s(0, 100, 'APPROVED'),
      s(100, 200, 'AT_RISK'),
      s(200, 500, 'APPROVED'),
      s(500, 600, 'AT_RISK'),
      s(600, 1000, 'APPROVED'),
    ]);
  });

  it('clips ranges to the extent', () => {
    expect(paintRanges(r(100, 200), { APPROVED: [r(0, 150)], REJECTED: [r(180, 500)] })).toEqual([
      s(100, 150, 'APPROVED'),
      s(150, 180, 'NOT_STARTED'),
      s(180, 200, 'REJECTED'),
    ]);
  });

  it('handles a one-metre extent', () => {
    expect(paintRanges(r(5, 6), { APPROVED: [r(5, 6)] })).toEqual([s(5, 6, 'APPROVED')]);
  });

  it('returns frozen segments', () => {
    const out = paintRanges(extent, { APPROVED: [r(0, 10)] });
    expect(Object.isFrozen(out)).toBe(true);
    expect(out.every((x) => Object.isFrozen(x) && Object.isFrozen(x.range))).toBe(true);
  });

  it.each([
    ['an invalid extent', () => paintRanges(r(5, 5), {}), 'INVALID_RANGE', /extent/],
    ['missing statuses', () => paintRanges(extent, null), 'VALIDATION', /object of range lists/],
    ['an unknown status', () => paintRanges(extent, { DONE: [] }), 'VALIDATION', /"DONE"/],
    [
      'NOT_STARTED as input',
      () => paintRanges(extent, { NOT_STARTED: [r(0, 1)] }),
      'VALIDATION',
      /"NOT_STARTED"/,
    ],
    [
      'an invalid range',
      () => paintRanges(extent, { APPROVED: [r(5, 5)] }),
      'VALIDATION',
      /valid ranges/,
    ],
    ['a non-list', () => paintRanges(extent, { APPROVED: r(0, 1) }), 'VALIDATION', /valid ranges/],
  ])('rejects %s', (_label, fn, code, message) => {
    const err = errorOf(fn);
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(code);
    expect(err.message).toMatch(message);
  });
});

// ===========================================================================
// paintStrip: colours from the facts
// ===========================================================================
const strip = (over) =>
  paintStrip({
    pkg: PKG,
    layers: LAYERS,
    asOf: T(20),
    segments: [],
    revocations: [],
    flags: [],
    rfis: [],
    ...over,
  });
const row = (result, layerId) => result.rows.find((x) => x.layerId === layerId).segments;
const within = (segments, from, to) =>
  segments
    .filter((x) => x.range.end > from && x.range.start < to)
    .map((x) => ({
      range: r(Math.max(x.range.start, from), Math.min(x.range.end, to)),
      status: x.status,
    }));

describe('paintStrip: basics', () => {
  it('an empty package is NOT_STARTED on every layer, bottom layer first', () => {
    const result = strip({});
    expect(result.extent).toEqual(r(0, 20000));
    expect(result.rows.map((x) => x.layer)).toEqual([
      'EMBANKMENT',
      'SUBGRADE',
      'GSB',
      'WMM',
      'DBM',
      'BC',
    ]);
    for (const x of result.rows) expect(x.segments).toEqual([s(0, 20000, 'NOT_STARTED')]);
  });

  it('a layer approved over the whole package is one APPROVED segment', () => {
    const result = strip({
      rfis: [rfi('E', L.EMBANKMENT, 'APPROVED', 0, 20000)],
      segments: [seg('sE', 'E', L.EMBANKMENT, 0, 20000, T(1))],
    });
    expect(row(result, L.EMBANKMENT)).toEqual([s(0, 20000, 'APPROVED')]);
  });

  it('paints each status from its fact', () => {
    const result = strip({
      rfis: [
        rfi('A', L.GSB, 'APPROVED', 0, 100),
        rfi('Rv', L.GSB, 'PARTLY_APPROVED', 100, 300),
        rfi('Ri', L.GSB, 'APPROVED', 300, 400),
        rfi('U', L.GSB, 'SCHEDULED', 400, 500),
        rfi('Rj', L.GSB, 'REJECTED', 500, 600),
        rfi('D', L.GSB, 'DRAFT', 600, 700),
      ],
      segments: [
        seg('sA', 'A', L.GSB, 0, 100, T(1)),
        seg('sRv', 'Rv', L.GSB, 100, 300, T(1)),
        seg('sRi', 'Ri', L.GSB, 300, 400, T(1)),
      ],
      revocations: [
        {
          id: 'V',
          segmentId: 'sRv',
          rfiId: 'Rv',
          layerId: L.GSB,
          range: r(200, 300),
          revokedAt: T(2),
        },
      ],
      flags: [flag('F', 'Ri', L.GSB, 300, 400, T(3))],
    });
    expect(within(row(result, L.GSB), 0, 800)).toEqual([
      s(0, 200, 'APPROVED'),
      s(200, 300, 'REVOKED'),
      s(300, 400, 'AT_RISK'),
      s(400, 500, 'UNDER_INSPECTION'),
      s(500, 600, 'REJECTED'),
      s(600, 800, 'NOT_STARTED'), // the draft reserves nothing
    ]);
  });

  it.each(['SUBMITTED', 'SCHEDULED', 'INSPECTED'])(
    'an RFI in status %s is UNDER_INSPECTION',
    (status) => {
      const result = strip({ rfis: [rfi('U', L.WMM, status, 1000, 2000)] });
      expect(within(row(result, L.WMM), 1000, 2000)).toEqual([s(1000, 2000, 'UNDER_INSPECTION')]);
    },
  );
});

describe('paintStrip: overlapping facts', () => {
  it('REVOKED over AT_RISK: a still-open flag over a revoked stretch shows REVOKED', () => {
    const result = strip({
      rfis: [rfi('W', L.WMM, 'PARTLY_APPROVED', 0, 500)],
      segments: [seg('sW', 'W', L.WMM, 0, 500, T(1))],
      revocations: [
        {
          id: 'V',
          segmentId: 'sW',
          rfiId: 'W',
          layerId: L.WMM,
          range: r(100, 300),
          revokedAt: T(3),
        },
      ],
      flags: [flag('F', 'W', L.WMM, 0, 300, T(2))],
    });
    expect(within(row(result, L.WMM), 0, 500)).toEqual([
      s(0, 100, 'AT_RISK'),
      s(100, 300, 'REVOKED'),
      s(300, 500, 'APPROVED'),
    ]);
  });

  it('a re-approval replaces REVOKED with APPROVED (the revocation stays on record)', () => {
    const facts = {
      rfis: [rfi('G', L.GSB, 'PARTLY_APPROVED', 0, 500), rfi('Gw', L.GSB, 'APPROVED', 100, 300)],
      segments: [seg('sG', 'G', L.GSB, 0, 500, T(1)), seg('sGw', 'Gw', L.GSB, 100, 300, T(5))],
      revocations: [
        {
          id: 'V',
          segmentId: 'sG',
          rfiId: 'G',
          layerId: L.GSB,
          range: r(100, 300),
          revokedAt: T(3),
        },
      ],
    };
    expect(within(row(strip({ ...facts, asOf: T(4) }), L.GSB), 0, 500)).toEqual([
      s(0, 100, 'APPROVED'),
      s(100, 300, 'REVOKED'),
      s(300, 500, 'APPROVED'),
    ]);
    expect(within(row(strip({ ...facts, asOf: T(5) }), L.GSB), 0, 500)).toEqual([
      s(0, 500, 'APPROVED'),
    ]);
  });

  it('several overlapping and duplicate flags paint one AT_RISK stretch (union)', () => {
    const result = strip({
      rfis: [rfi('D', L.DBM, 'APPROVED', 0, 1000)],
      segments: [seg('sD', 'D', L.DBM, 0, 1000, T(1))],
      flags: [
        flag('F2', 'D', L.DBM, 100, 300, T(2)),
        flag('F5', 'D', L.DBM, 300, 400, T(2)),
        flag('F7', 'D', L.DBM, 100, 300, T(3)),
      ],
    });
    expect(within(row(result, L.DBM), 0, 1000)).toEqual([
      s(0, 100, 'APPROVED'),
      s(100, 400, 'AT_RISK'),
      s(400, 1000, 'APPROVED'),
    ]);
  });

  it('a flag on an open RFI shows AT_RISK over UNDER_INSPECTION', () => {
    const result = strip({
      rfis: [rfi('B', L.BC, 'SUBMITTED', 0, 400)],
      flags: [flag('F', 'B', L.BC, 100, 300, T(2))],
    });
    expect(within(row(result, L.BC), 0, 400)).toEqual([
      s(0, 100, 'UNDER_INSPECTION'),
      s(100, 300, 'AT_RISK'),
      s(300, 400, 'UNDER_INSPECTION'),
    ]);
  });

  it('a partly approved RFI: approved part APPROVED, leftover revision as its own status', () => {
    const base = {
      rfis: [
        rfi('W', L.WMM, 'PARTLY_APPROVED', 10000, 10500),
        rfi('W_R1', L.WMM, 'DRAFT', 10300, 10500, {
          parentId: 'W',
          rootId: 'W',
          revision: 1,
          origin: 'PARTIAL_LEFTOVER',
        }),
      ],
      segments: [seg('sW', 'W', L.WMM, 10000, 10300, T(1))],
    };
    expect(within(row(strip(base), L.WMM), 10000, 10500)).toEqual([
      s(10000, 10300, 'APPROVED'),
      s(10300, 10500, 'NOT_STARTED'),
    ]);
    const submitted = {
      ...base,
      rfis: base.rfis.map((x) => (x.id === 'W_R1' ? { ...x, status: 'SUBMITTED' } : x)),
    };
    expect(within(row(strip(submitted), L.WMM), 10000, 10500)).toEqual([
      s(10000, 10300, 'APPROVED'),
      s(10300, 10500, 'UNDER_INSPECTION'),
    ]);
  });

  it('several RFIs on one layer: a resubmission over a rejected stretch shows UNDER_INSPECTION', () => {
    const result = strip({
      rfis: [rfi('Rj', L.GSB, 'REJECTED', 0, 500), rfi('R1', L.GSB, 'INSPECTED', 200, 500)],
    });
    expect(within(row(result, L.GSB), 0, 600)).toEqual([
      s(0, 200, 'REJECTED'),
      s(200, 500, 'UNDER_INSPECTION'),
      s(500, 600, 'NOT_STARTED'),
    ]);
  });

  it('touching RFIs with the same status merge; with different statuses they split at the exact metre', () => {
    const result = strip({
      rfis: [
        rfi('a', L.GSB, 'SUBMITTED', 0, 100),
        rfi('b', L.GSB, 'SCHEDULED', 100, 200),
        rfi('c', L.GSB, 'REJECTED', 200, 300),
      ],
    });
    expect(within(row(result, L.GSB), 0, 300)).toEqual([
      s(0, 200, 'UNDER_INSPECTION'),
      s(200, 300, 'REJECTED'),
    ]);
  });

  it('layers are painted independently', () => {
    const result = strip({
      rfis: [rfi('G', L.GSB, 'APPROVED', 0, 100)],
      segments: [seg('sG', 'G', L.GSB, 0, 100, T(1))],
      flags: [flag('F', 'G', L.GSB, 0, 100, T(2))],
    });
    expect(within(row(result, L.WMM), 0, 100)).toEqual([s(0, 100, 'NOT_STARTED')]);
  });
});

describe('paintStrip: as-of and package boundaries', () => {
  it('approvals after asOf are not painted; flags count from raisedAt and stop at resolvedAt', () => {
    const facts = {
      rfis: [rfi('G', L.GSB, 'APPROVED', 0, 100)],
      segments: [seg('sG', 'G', L.GSB, 0, 100, T(5))],
      flags: [flag('F', 'G', L.GSB, 0, 100, T(6), T(8))],
    };
    const at = (n) => within(row(strip({ ...facts, asOf: T(n) }), L.GSB), 0, 100);
    expect(at(4)).toEqual([s(0, 100, 'NOT_STARTED')]);
    expect(at(5)).toEqual([s(0, 100, 'APPROVED')]);
    expect(at(6)).toEqual([s(0, 100, 'AT_RISK')]);
    expect(at(8)).toEqual([s(0, 100, 'APPROVED')]); // resolved exactly at T8
  });

  it('covers exactly the package bounds and clips facts that extend past them', () => {
    const result = paintStrip({
      pkg: { id: 1, startM: 1000, endM: 2000 },
      layers: LAYERS,
      asOf: T(20),
      rfis: [rfi('G', L.GSB, 'APPROVED', 500, 1200), rfi('W', L.WMM, 'SUBMITTED', 1900, 2500)],
      segments: [seg('sG', 'G', L.GSB, 500, 1200, T(1))],
      revocations: [],
      flags: [],
    });
    expect(result.extent).toEqual(r(1000, 2000));
    expect(row(result, L.GSB)).toEqual([s(1000, 1200, 'APPROVED'), s(1200, 2000, 'NOT_STARTED')]);
    expect(row(result, L.WMM)).toEqual([
      s(1000, 1900, 'NOT_STARTED'),
      s(1900, 2000, 'UNDER_INSPECTION'),
    ]);
  });

  it('facts touching a package edge paint nothing inside it (half-open)', () => {
    const result = paintStrip({
      pkg: { id: 1, startM: 1000, endM: 2000 },
      layers: LAYERS,
      asOf: T(20),
      rfis: [rfi('a', L.GSB, 'REJECTED', 500, 1000), rfi('b', L.GSB, 'REJECTED', 2000, 2500)],
      segments: [],
      revocations: [],
      flags: [],
    });
    expect(row(result, L.GSB)).toEqual([s(1000, 2000, 'NOT_STARTED')]);
  });
});

// ===========================================================================
// §11 worked cascade, as strips (expected colours derived from the §11
// facts and the colour definitions; the architecture has no strip example)
// ===========================================================================
describe('strips through the §11 worked cascade', () => {
  const walkthrough = (b1Status) => ({
    pkg: PKG,
    layers: LAYERS,
    rfis: [
      rfi('G1', L.GSB, 'PARTLY_APPROVED', 10000, 10500),
      rfi('W1', L.WMM, 'PARTLY_APPROVED', 10000, 10500),
      rfi('D1', L.DBM, 'PARTLY_APPROVED', 10000, 10400),
      rfi('B1', L.BC, b1Status, 10000, 10400),
      rfi('G1R1', L.GSB, 'APPROVED', 10100, 10300, {
        parentId: 'G1',
        rootId: 'G1',
        revision: 1,
        origin: 'REVOCATION_REWORK',
        originRevocationId: 'V1',
      }),
      rfi('G1R2', L.GSB, 'APPROVED', 10300, 10450, {
        parentId: 'G1',
        rootId: 'G1',
        revision: 2,
        origin: 'REVOCATION_REWORK',
        originRevocationId: 'V2',
      }),
      rfi('W1R1', L.WMM, 'APPROVED', 10100, 10300, {
        parentId: 'W1',
        rootId: 'W1',
        revision: 1,
        origin: 'REVOCATION_REWORK',
        originRevocationId: 'V3',
      }),
      rfi('D1R1', L.DBM, 'DRAFT', 10100, 10300, {
        parentId: 'D1',
        rootId: 'D1',
        revision: 1,
        origin: 'REVOCATION_REWORK',
        originRevocationId: 'V4',
      }),
    ],
    segments: [
      seg('S_G1', 'G1', L.GSB, 10000, 10500, T(1)),
      seg('S_W1', 'W1', L.WMM, 10000, 10500, T(2)),
      seg('S_D1', 'D1', L.DBM, 10000, 10400, T(3)),
      seg('S_G1R1', 'G1R1', L.GSB, 10100, 10300, T(10)),
      seg('S_W1R1', 'W1R1', L.WMM, 10100, 10300, T(11)),
      seg('S_G1R2', 'G1R2', L.GSB, 10300, 10450, T(12)),
    ],
    revocations: [
      {
        id: 'V1',
        segmentId: 'S_G1',
        rfiId: 'G1',
        layerId: L.GSB,
        range: r(10100, 10300),
        revokedAt: T(5),
      },
      {
        id: 'V2',
        segmentId: 'S_G1',
        rfiId: 'G1',
        layerId: L.GSB,
        range: r(10300, 10450),
        revokedAt: T(6),
      },
      {
        id: 'V3',
        segmentId: 'S_W1',
        rfiId: 'W1',
        layerId: L.WMM,
        range: r(10100, 10300),
        revokedAt: T(7),
      },
      {
        id: 'V4',
        segmentId: 'S_D1',
        rfiId: 'D1',
        layerId: L.DBM,
        range: r(10100, 10300),
        revokedAt: T(9),
      },
    ],
    flags: [
      flag('F1', 'W1', L.WMM, 10100, 10300, T(5), T(7)),
      flag('F2', 'D1', L.DBM, 10100, 10300, T(5), T(9)),
      flag('F3', 'B1', L.BC, 10100, 10300, T(5), T(8)),
      flag('F4', 'W1', L.WMM, 10300, 10450, T(6), T(13)),
      flag('F5', 'D1', L.DBM, 10300, 10400, T(6), T(14)),
      flag('F6', 'B1', L.BC, 10300, 10400, T(6), T(8)),
      flag('F7', 'D1', L.DBM, 10100, 10300, T(7), T(9)),
      flag('F8', 'B1', L.BC, 10100, 10300, T(7), T(8)),
    ],
  });
  const at = (n) => {
    const result = paintStrip({ ...walkthrough(n < 8 ? 'SUBMITTED' : 'REJECTED'), asOf: T(n) });
    return Object.fromEntries(
      [L.GSB, L.WMM, L.DBM, L.BC].map((l) => [l, within(row(result, l), 10000, 10500)]),
    );
  };

  it('T4: everything approved; BC under inspection', () => {
    const x = at(4);
    expect(x[L.GSB]).toEqual([s(10000, 10500, 'APPROVED')]);
    expect(x[L.WMM]).toEqual([s(10000, 10500, 'APPROVED')]);
    expect(x[L.DBM]).toEqual([s(10000, 10400, 'APPROVED'), s(10400, 10500, 'NOT_STARTED')]);
    expect(x[L.BC]).toEqual([s(10000, 10400, 'UNDER_INSPECTION'), s(10400, 10500, 'NOT_STARTED')]);
  });

  it('T5: GSB revoked on 10+100-10+300; every layer above at risk there', () => {
    const x = at(5);
    expect(x[L.GSB]).toEqual([
      s(10000, 10100, 'APPROVED'),
      s(10100, 10300, 'REVOKED'),
      s(10300, 10500, 'APPROVED'),
    ]);
    expect(x[L.WMM]).toEqual([
      s(10000, 10100, 'APPROVED'),
      s(10100, 10300, 'AT_RISK'),
      s(10300, 10500, 'APPROVED'),
    ]);
    expect(x[L.DBM]).toEqual([
      s(10000, 10100, 'APPROVED'),
      s(10100, 10300, 'AT_RISK'),
      s(10300, 10400, 'APPROVED'),
      s(10400, 10500, 'NOT_STARTED'),
    ]);
    expect(x[L.BC]).toEqual([
      s(10000, 10100, 'UNDER_INSPECTION'),
      s(10100, 10300, 'AT_RISK'),
      s(10300, 10400, 'UNDER_INSPECTION'),
      s(10400, 10500, 'NOT_STARTED'),
    ]);
  });

  it('T7: WMM revoked on 10+100-10+300 and at risk on 10+300-10+450; DBM at risk on the F2/F5/F7 union', () => {
    const x = at(7);
    expect(x[L.WMM]).toEqual([
      s(10000, 10100, 'APPROVED'),
      s(10100, 10300, 'REVOKED'),
      s(10300, 10450, 'AT_RISK'),
      s(10450, 10500, 'APPROVED'),
    ]);
    expect(x[L.DBM]).toEqual([
      s(10000, 10100, 'APPROVED'),
      s(10100, 10400, 'AT_RISK'),
      s(10400, 10500, 'NOT_STARTED'),
    ]);
  });

  it('T9: DBM revoked on 10+100-10+300, F5 still at risk; BC rejected', () => {
    const x = at(9);
    expect(x[L.DBM]).toEqual([
      s(10000, 10100, 'APPROVED'),
      s(10100, 10300, 'REVOKED'),
      s(10300, 10400, 'AT_RISK'),
      s(10400, 10500, 'NOT_STARTED'),
    ]);
    expect(x[L.BC]).toEqual([s(10000, 10400, 'REJECTED'), s(10400, 10500, 'NOT_STARTED')]);
  });

  it('T10: the GSB re-approval turns 10+100-10+300 back to APPROVED; 10+300-10+450 still REVOKED', () => {
    expect(at(10)[L.GSB]).toEqual([
      s(10000, 10300, 'APPROVED'),
      s(10300, 10450, 'REVOKED'),
      s(10450, 10500, 'APPROVED'),
    ]);
  });

  it('T14: GSB and WMM fully approved; DBM keeps its revoked stretch until D1/R1 is approved', () => {
    const x = at(14);
    expect(x[L.GSB]).toEqual([s(10000, 10500, 'APPROVED')]);
    expect(x[L.WMM]).toEqual([s(10000, 10500, 'APPROVED')]);
    expect(x[L.DBM]).toEqual([
      s(10000, 10100, 'APPROVED'),
      s(10100, 10300, 'REVOKED'),
      s(10300, 10400, 'APPROVED'),
      s(10400, 10500, 'NOT_STARTED'),
    ]);
  });
});

// ===========================================================================
// Validation, purity, determinism
// ===========================================================================
describe('paintStrip: malformed input (VALIDATION)', () => {
  const ok = {
    pkg: PKG,
    layers: LAYERS,
    asOf: T(1),
    segments: [],
    revocations: [],
    flags: [],
    rfis: [],
  };
  it.each([
    ['no state', undefined, /state object/],
    ['no package', { ...ok, pkg: undefined }, /pkg needs valid bounds/],
    ['empty package', { ...ok, pkg: { id: 1, startM: 100, endM: 100 } }, /pkg needs valid bounds/],
    ['invalid layers', { ...ok, layers: [] }, /At least one layer/],
    ['missing asOf', { ...ok, asOf: undefined }, /asOf/],
    ['missing flags', { ...ok, flags: undefined }, /flags must be an array/],
    [
      'an RFI with an unknown status',
      { ...ok, rfis: [rfi('X', L.GSB, 'OPEN', 0, 1)] },
      /unknown status/,
    ],
    [
      'a segment of an unknown RFI',
      { ...ok, segments: [seg('s', 'ghost', L.GSB, 0, 1, 0)] },
      /unknown RFI/,
    ],
    ['an invalid flag', { ...ok, flags: [flag('F', 'X', L.GSB, 5, 5, 0)] }, /invalid range/],
  ])('%s', (_label, state, message) => {
    const err = errorOf(() => paintStrip(state));
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(ERROR_CODES.VALIDATION);
    expect(err.message).toMatch(message);
  });
});

describe('paintStrip: purity', () => {
  const state = () => ({
    pkg: PKG,
    layers: LAYERS,
    asOf: T(9),
    rfis: [rfi('G', L.GSB, 'PARTLY_APPROVED', 0, 500), rfi('W', L.WMM, 'SUBMITTED', 0, 500)],
    segments: [seg('sG', 'G', L.GSB, 0, 500, T(1))],
    revocations: [
      { id: 'V', segmentId: 'sG', rfiId: 'G', layerId: L.GSB, range: r(100, 200), revokedAt: T(2) },
    ],
    flags: [flag('F', 'W', L.WMM, 100, 200, T(2))],
  });

  it('does not mutate deep-frozen input and returns frozen output', () => {
    const input = deepFreeze(state());
    const snapshot = JSON.stringify(input);
    const result = paintStrip(input);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.rows)).toBe(true);
    expect(result.rows.every((x) => Object.isFrozen(x) && Object.isFrozen(x.segments))).toBe(true);
  });

  it('is deterministic and independent of the order of the facts', () => {
    const a = state();
    const b = { ...a, rfis: [...a.rfis].reverse(), layers: [...LAYERS].reverse() };
    expect(paintStrip(b)).toEqual(paintStrip(a));
    expect(paintStrip(a)).toEqual(paintStrip(state()));
  });
});

// ===========================================================================
// Property-based tests against an independent per-metre model
// ===========================================================================
// Model written from the colour definitions: for each metre, check every
// colour's own condition directly from the raw facts, then take the first
// that holds in the BR-43 order.
const U = 160;
const LAYERS2 = [
  { id: 1, code: 'A', sequence: 1 },
  { id: 2, code: 'B', sequence: 2 },
];
const STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'SCHEDULED',
  'INSPECTED',
  'APPROVED',
  'PARTLY_APPROVED',
  'REJECTED',
  'REVOKED',
];

const rangeArb = fc
  .tuple(fc.integer({ min: 0, max: U - 1 }), fc.integer({ min: 1, max: 60 }))
  .map(([a, len]) => r(a, Math.min(a + len, U)));
const timeArb = fc.integer({ min: 0, max: 20 });

const stateArb = fc
  .record({
    rfiSpecs: fc.array(
      fc.record({
        layerId: fc.constantFrom(1, 2),
        status: fc.constantFrom(...STATUSES),
        range: rangeArb,
        approvedAt: fc.option(timeArb, { nil: null }),
      }),
      { maxLength: 8 },
    ),
    revSpecs: fc.array(fc.record({ pick: fc.nat(), a: fc.nat(), b: fc.nat(), at: timeArb }), {
      maxLength: 5,
    }),
    flagSpecs: fc.array(
      fc.record({
        pick: fc.nat(),
        range: rangeArb,
        at: timeArb,
        resolveAfter: fc.option(fc.integer({ min: 0, max: 10 }), { nil: null }),
      }),
      { maxLength: 5 },
    ),
    asOf: fc.integer({ min: 0, max: 30 }),
    pkgStart: fc.integer({ min: 0, max: 40 }),
    pkgLen: fc.integer({ min: 1, max: U }),
  })
  .map(({ rfiSpecs, revSpecs, flagSpecs, asOf, pkgStart, pkgLen }) => {
    const rfis = rfiSpecs.map((x, i) =>
      rfi(`R${i}`, x.layerId, x.status, x.range.start, x.range.end, { serial: i + 1 }),
    );
    // approval segments on the RFI's own range (any status: revoked RFIs keep theirs)
    const segments = rfiSpecs.flatMap((x, i) =>
      x.approvedAt === null
        ? []
        : [seg(`S${i}`, `R${i}`, x.layerId, x.range.start, x.range.end, x.approvedAt)],
    );
    const revocations = segments.length
      ? revSpecs.map((v, i) => {
          const sg = segments[v.pick % segments.length];
          const start = sg.range.start + (v.a % (sg.range.end - sg.range.start));
          const end = start + 1 + (v.b % (sg.range.end - start));
          return {
            id: `V${i}`,
            segmentId: sg.id,
            rfiId: sg.rfiId,
            layerId: sg.layerId,
            range: r(start, end),
            revokedAt: v.at,
          };
        })
      : [];
    const flags = rfis.length
      ? flagSpecs.map((f, i) => {
          const target = rfis[f.pick % rfis.length];
          return flag(
            `F${i}`,
            target.id,
            target.layerId,
            f.range.start,
            f.range.end,
            f.at,
            f.resolveAfter === null ? null : f.at + f.resolveAfter,
          );
        })
      : [];
    return {
      pkg: { id: 1, startM: pkgStart, endM: Math.min(pkgStart + pkgLen, U + 40) },
      layers: LAYERS2,
      asOf,
      rfis,
      segments,
      revocations,
      flags,
    };
  });

function modelColour(state, layerId, m) {
  const { asOf } = state;
  const inR = (x) => x.start <= m && m < x.end;
  const approved = state.segments.some(
    (sg) =>
      sg.layerId === layerId &&
      sg.approvedAt <= asOf &&
      inR(sg.range) &&
      !state.revocations.some((v) => v.segmentId === sg.id && v.revokedAt <= asOf && inR(v.range)),
  );
  const revoked = state.revocations.some(
    (v) => v.layerId === layerId && v.revokedAt <= asOf && inR(v.range),
  );
  const atRisk = state.flags.some(
    (f) =>
      f.layerId === layerId &&
      f.raisedAt <= asOf &&
      (f.resolvedAt === null || f.resolvedAt > asOf) &&
      inR(f.range),
  );
  const status = (list) =>
    state.rfis.some((x) => x.layerId === layerId && list.includes(x.status) && inR(x.range));
  if (revoked && !approved) return 'REVOKED';
  if (atRisk) return 'AT_RISK';
  if (approved) return 'APPROVED';
  if (status(['SUBMITTED', 'SCHEDULED', 'INSPECTED'])) return 'UNDER_INSPECTION';
  if (status(['REJECTED'])) return 'REJECTED';
  return 'NOT_STARTED';
}

describe('paintStrip (properties)', () => {
  it('every row is an exact, gap-free, non-overlapping partition of the package', () => {
    fc.assert(
      fc.property(stateArb, (state) => {
        const { extent, rows } = paintStrip(state);
        for (const { segments } of rows) {
          expect(segments[0].range.start).toBe(extent.start);
          expect(segments[segments.length - 1].range.end).toBe(extent.end);
          segments.forEach((x, i) => {
            expect(x.range.start).toBeLessThan(x.range.end);
            expect(Object.values(STRIP_STATUS)).toContain(x.status);
            if (i > 0) {
              expect(x.range.start).toBe(segments[i - 1].range.end); // no gap, no overlap
              expect(x.status).not.toBe(segments[i - 1].status); // merged when equal
            }
          });
        }
      }),
      { numRuns: 400 },
    );
  });

  it('every metre has exactly the colour the per-metre model gives', () => {
    fc.assert(
      fc.property(stateArb, (state) => {
        const { extent, rows } = paintStrip(state);
        for (const { layerId, segments } of rows) {
          for (const x of segments) {
            for (let m = x.range.start; m < x.range.end; m += 1) {
              expect(x.status).toBe(modelColour(state, layerId, m));
            }
          }
          expect(segments.reduce((n, x) => n + x.range.end - x.range.start, 0)).toBe(
            extent.end - extent.start,
          );
        }
      }),
      { numRuns: 400 },
    );
  });

  it('duplicating every flag never changes the strip (union semantics)', () => {
    fc.assert(
      fc.property(stateArb, (state) => {
        const doubled = {
          ...state,
          flags: [...state.flags, ...state.flags.map((f) => ({ ...f, id: `${f.id}d` }))],
        };
        expect(paintStrip(doubled)).toEqual(paintStrip(state));
      }),
      { numRuns: 200 },
    );
  });
});

describe('domain entry point', () => {
  it('re-exports the painter', () => {
    expect(domain.STRIP_PRIORITY).toBe(STRIP_PRIORITY);
    expect(domain.paintRanges).toBe(paintRanges);
    expect(domain.paintStrip).toBe(paintStrip);
  });
});
