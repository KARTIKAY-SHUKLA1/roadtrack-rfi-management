import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ERROR_CODES, OPEN_RFI_STATUSES, RFI_STATUS } from '@roadtrack/shared';
import {
  RULESETS,
  lowerLayerCertified,
  noOverlapOnLayer,
  notAtRisk,
  rangeInsidePackage,
  runRules,
} from '../../../../src/domain/rules/index.js';
import { DomainError, violation } from '../../../../src/domain/errors.js';
import * as domain from '../../../../src/domain/index.js';
import { L, PKG, ctx, deepFreeze, flag, r, rfi, seg } from './fixtures.js';

const GSB_PANEL = [seg('G-a', L.GSB, 10000, 10500, 1), seg('G-b', L.GSB, 10700, 11000, 2)];

function errorOf(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected an error');
}

describe('RULESETS', () => {
  it('submission checks range, lower layer, own-layer risk and overlap, in that order', () => {
    expect(RULESETS.submit).toEqual([
      rangeInsidePackage,
      lowerLayerCertified,
      notAtRisk,
      noOverlapOnLayer,
    ]);
  });

  it('approval and partial approval re-check range, lower layer and own-layer risk (§7, §9)', () => {
    expect(RULESETS.approve).toEqual([rangeInsidePackage, lowerLayerCertified, notAtRisk]);
    expect(RULESETS.partialApprove).toEqual([rangeInsidePackage, lowerLayerCertified, notAtRisk]);
  });

  it('cannot be modified', () => {
    expect(Object.isFrozen(RULESETS)).toBe(true);
    expect(() => RULESETS.submit.push(() => [])).toThrow(TypeError);
  });
});

describe('panel scenario (§3 steps 1-2)', () => {
  it('WMM 10+000 to 11+000 is refused, naming exactly 10+500 to 10+700', () => {
    const result = runRules(RULESETS.submit, ctx({ range: r(10000, 11000), segments: GSB_PANEL }));
    expect(result).toEqual([
      {
        code: 'LAYER_NOT_CERTIFIED',
        message: 'GSB not approved on 10+500 to 10+700',
        details: { layer: 'GSB', layerId: L.GSB, missing: [r(10500, 10700)], atRisk: [] },
      },
    ]);
  });

  it('WMM 10+000 to 10+500 passes every submission rule', () => {
    expect(runRules(RULESETS.submit, ctx({ range: r(10000, 10500), segments: GSB_PANEL }))).toEqual(
      [],
    );
  });

  it('the layer rule is re-checked at approval: a revocation in between blocks it', () => {
    const base = ctx({ range: r(10000, 10500), segments: GSB_PANEL });
    expect(runRules(RULESETS.approve, base)).toEqual([]);
    const afterRevocation = {
      ...base,
      revocations: [
        { id: 'V', segmentId: 'G-a', layerId: L.GSB, range: r(10100, 10300), revokedAt: 5 },
      ],
    };
    expect(runRules(RULESETS.approve, afterRevocation)[0].message).toBe(
      'GSB not approved on 10+100 to 10+300',
    );
  });
});

describe('open risk flags block operations on their metres (§7, BR-32, BR-52)', () => {
  // WMM RFI on [10000, 10500); GSB below is certified; an open flag sits on
  // the WMM range itself (e.g. after a GSB revocation further down).
  const flagged = ctx({
    range: r(10000, 10500),
    segments: GSB_PANEL,
    flags: [flag('F1', L.WMM, 10100, 10300, 5)],
  });

  it.each(['approve', 'partialApprove', 'submit'])('%s is refused with AT_RISK', (op) => {
    expect(runRules(RULESETS[op], flagged)).toEqual([
      {
        code: 'AT_RISK',
        message: 'WMM is at risk on 10+100 to 10+300',
        details: { layer: 'WMM', atRisk: [r(10100, 10300)] },
      },
    ]);
  });

  it('a partial approval of only the clean part passes (BR-32)', () => {
    expect(runRules(RULESETS.partialApprove, { ...flagged, range: r(10300, 10500) })).toEqual([]);
  });

  it('once the flag is resolved, approval passes again', () => {
    const resolved = { ...flagged, flags: [flag('F1', L.WMM, 10100, 10300, 5, 50)], asOf: 50 };
    expect(runRules(RULESETS.approve, resolved)).toEqual([]);
  });
});

describe('runRules collects every violation together', () => {
  it('returns [] when every rule passes', () => {
    expect(runRules(RULESETS.submit, ctx({ layerId: L.EMBANKMENT, range: r(0, 100) }))).toEqual([]);
  });

  it('returns a single violation when one rule fails', () => {
    const result = runRules(RULESETS.submit, ctx({ range: r(10000, 10500) }));
    expect(result.map((v) => v.code)).toEqual(['LAYER_NOT_CERTIFIED']);
  });

  it('returns violations from several rules at once, in rule order', () => {
    const c = ctx({
      range: r(19900, 20100),
      segments: [seg('W', L.WMM, 19950, 20000)],
      rfis: [rfi('R1', L.WMM, 'SCHEDULED', 19800, 19920)],
    });
    expect(runRules(RULESETS.submit, c).map((v) => v.code)).toEqual([
      'RANGE_OUTSIDE_PACKAGE',
      'LAYER_NOT_CERTIFIED',
      'OVERLAP',
      'OVERLAP',
    ]);
  });

  it('an invalid range produces only INVALID_RANGE (the other rules skip it)', () => {
    const result = runRules(RULESETS.submit, ctx({ range: r(500, 100), segments: GSB_PANEL }));
    expect(result.map((v) => v.code)).toEqual(['INVALID_RANGE']);
  });

  it('an empty rule list returns no violations', () => {
    expect(runRules([], ctx())).toEqual([]);
  });

  it('returns a frozen list and is deterministic', () => {
    const c = ctx({ range: r(10000, 11000), segments: GSB_PANEL });
    const a = runRules(RULESETS.submit, c);
    expect(Object.isFrozen(a)).toBe(true);
    expect(runRules(RULESETS.submit, c)).toEqual(a);
  });
});

describe('extending the pipeline', () => {
  it('a new rule is just a function added to the list; runRules is unchanged', () => {
    const minimumLength = (c) =>
      c.range.end - c.range.start < 100
        ? [violation(ERROR_CODES.VALIDATION, 'An RFI must cover at least 100 m')]
        : [];
    const result = runRules(
      [...RULESETS.submit, minimumLength],
      ctx({ layerId: L.EMBANKMENT, range: r(0, 50) }),
    );
    expect(result).toEqual([{ code: 'VALIDATION', message: 'An RFI must cover at least 100 m' }]);
  });

  it('rejects rules that are not functions or that do not return an array', () => {
    expect(() => runRules([null], ctx())).toThrow(TypeError);
    expect(() => runRules('submit', ctx())).toThrow(TypeError);
    expect(() => runRules([function broken() {}], ctx())).toThrow(
      'Rule broken must return an array of violations',
    );
  });
});

describe('malformed context is a programming error (VALIDATION, thrown)', () => {
  it.each([
    ['no context', undefined, /a context object is required/],
    ['package without id', ctx({ pkg: { startM: 0, endM: 100 } }), /pkg needs a positive/],
    ['package with bad bounds', ctx({ pkg: { ...PKG, startM: 100, endM: 100 } }), /valid bounds/],
    ['invalid layer order', ctx({ layers: [] }), /At least one layer/],
    ['unknown layerId', ctx({ layerId: 99 }), /Unknown layer id 99/],
    ['missing asOf', ctx({ asOf: undefined }), /asOf/],
    ['empty rfiId', ctx({ rfiId: '' }), /rfiId/],
    ['missing segments', ctx({ segments: undefined }), /segments must be an array/],
    ['missing rfis', ctx({ rfis: undefined }), /rfis must be an array/],
    [
      'RFI from another package',
      ctx({ rfis: [{ ...rfi('X', L.WMM, 'SUBMITTED', 0, 1), packageId: 2 }] }),
      /another package/,
    ],
    ['RFI with unknown status', ctx({ rfis: [rfi('X', L.WMM, 'OPEN', 0, 1)] }), /unknown status/],
    ['RFI with invalid range', ctx({ rfis: [rfi('X', L.WMM, 'DRAFT', 5, 5)] }), /invalid range/],
    [
      'duplicate RFI ids',
      ctx({ rfis: [rfi('X', L.WMM, 'DRAFT', 0, 1), rfi('X', L.GSB, 'DRAFT', 0, 1)] }),
      /repeats id "X"/,
    ],
  ])('%s', (_label, c, message) => {
    const err = errorOf(() => runRules(RULESETS.submit, c));
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe('VALIDATION');
    expect(err.message).toMatch(message);
  });

  it('invalid coverage facts are rejected by the coverage functions', () => {
    const c = ctx({ flags: [flag('F', L.GSB, 10, 5)] });
    expect(errorOf(() => runRules(RULESETS.submit, c)).code).toBe('VALIDATION');
  });
});

describe('malformed RFIs in the context', () => {
  it.each([
    ['a null RFI', [null], /rfis\[0\] must be an object/],
    [
      'an RFI without an id',
      [{ ...rfi('X', L.WMM, 'DRAFT', 0, 1), id: '' }],
      /rfis\[0\] needs a text id/,
    ],
    [
      'an RFI with layerId 0',
      [{ ...rfi('X', L.WMM, 'DRAFT', 0, 1), layerId: 0 }],
      /invalid layerId/,
    ],
  ])('refuses %s', (_label, rfis, message) => {
    const err = errorOf(() => runRules(RULESETS.submit, ctx({ rfis })));
    expect(err.code).toBe('VALIDATION');
    expect(err.message).toMatch(message);
  });

  it('names an anonymous rule that returns something other than an array', () => {
    expect(() => runRules([() => undefined], ctx())).toThrow(
      'Rule (anonymous) must return an array of violations',
    );
  });
});

describe('purity', () => {
  it('never mutates the context', () => {
    const c = ctx({
      range: r(10000, 11000),
      segments: GSB_PANEL,
      flags: [flag('F', L.GSB, 10100, 10200)],
      rfis: [rfi('R', L.WMM, 'SUBMITTED', 10900, 11100)],
    });
    const snapshot = JSON.stringify(c);
    deepFreeze(c);
    runRules(RULESETS.submit, c);
    expect(JSON.stringify(c)).toBe(snapshot);
  });
});

// ---------------------------------------------------------------------------
// Property-based tests, against per-metre models written from BR-30 / BR-31
// ---------------------------------------------------------------------------
const U = 300;
const rangeArb = fc
  .tuple(fc.integer({ min: 0, max: U - 1 }), fc.integer({ min: 1, max: 120 }))
  .map(([start, len]) => r(start, Math.min(start + len, U)));
const statusArb = fc.constantFrom(...Object.values(RFI_STATUS));

const scenarioArb = fc.record({
  range: rangeArb,
  gsb: fc.array(rangeArb, { maxLength: 5 }),
  gsbFlags: fc.array(fc.record({ range: rangeArb, resolved: fc.boolean() }), { maxLength: 4 }),
  wmm: fc.array(rangeArb, { maxLength: 3 }),
  wmmFlags: fc.array(fc.record({ range: rangeArb, resolved: fc.boolean() }), { maxLength: 3 }),
  others: fc.array(
    fc.record({ range: rangeArb, status: statusArb, layerId: fc.constantFrom(L.GSB, L.WMM) }),
    {
      maxLength: 5,
    },
  ),
});

function toContext(s) {
  return ctx({
    layerId: L.WMM,
    range: s.range,
    asOf: 100,
    segments: [
      ...s.gsb.map((range, i) => seg(`G${i}`, L.GSB, range.start, range.end, 0)),
      ...s.wmm.map((range, i) => seg(`W${i}`, L.WMM, range.start, range.end, 0)),
    ],
    flags: [
      ...s.gsbFlags.map((f, i) =>
        flag(`F${i}`, L.GSB, f.range.start, f.range.end, 0, f.resolved ? 50 : null),
      ),
      ...s.wmmFlags.map((f, i) =>
        flag(`FW${i}`, L.WMM, f.range.start, f.range.end, 0, f.resolved ? 50 : null),
      ),
    ],
    rfis: s.others.map((o, i) => rfi(`R${i}`, o.layerId, o.status, o.range.start, o.range.end)),
  });
}

const covers = (ranges, m) => ranges.some((x) => x.start <= m && m < x.end);
const metresOf = (ranges) => {
  const out = [];
  for (const x of ranges) for (let m = x.start; m < x.end; m += 1) out.push(m);
  return out;
};

describe('rule properties', () => {
  it('layer rule: each metre of the range is ok, missing or at risk exactly as BR-30 says', () => {
    fc.assert(
      fc.property(scenarioArb, (s) => {
        const [v] = lowerLayerCertified(toContext(s));
        const openFlags = s.gsbFlags.filter((f) => !f.resolved).map((f) => f.range);
        const missing = [];
        const atRisk = [];
        for (let m = s.range.start; m < s.range.end; m += 1) {
          if (!covers(s.gsb, m)) missing.push(m);
          else if (covers(openFlags, m)) atRisk.push(m);
        }
        if (missing.length === 0 && atRisk.length === 0) {
          expect(v).toBeUndefined();
        } else {
          expect(metresOf(v.details.missing)).toEqual(missing);
          expect(metresOf(v.details.atRisk)).toEqual(atRisk);
        }
      }),
      { numRuns: 400 },
    );
  });

  it('overlap rule: one violation per conflict, exactly as BR-31 says', () => {
    fc.assert(
      fc.property(scenarioArb, (s) => {
        const result = noOverlapOnLayer(toContext(s));
        const touchesApproved = metresOf([s.range]).some((m) => covers(s.wmm, m));
        const conflictingRfis = s.others.filter(
          (o) =>
            o.layerId === L.WMM &&
            OPEN_RFI_STATUSES.includes(o.status) &&
            metresOf([s.range]).some((m) => covers([o.range], m)),
        ).length;
        expect(result).toHaveLength((touchesApproved ? 1 : 0) + conflictingRfis);
      }),
      { numRuns: 400 },
    );
  });

  it("runRules returns exactly the rules' own results, concatenated in order", () => {
    fc.assert(
      fc.property(scenarioArb, (s) => {
        const c = toContext(s);
        expect(runRules(RULESETS.submit, c)).toEqual([
          ...rangeInsidePackage(c),
          ...lowerLayerCertified(c),
          ...notAtRisk(c),
          ...noOverlapOnLayer(c),
        ]);
      }),
      { numRuns: 300 },
    );
  });

  it('the order of the facts does not change the result', () => {
    fc.assert(
      fc.property(scenarioArb, (s) => {
        const c = toContext(s);
        const reversed = {
          ...c,
          segments: [...c.segments].reverse(),
          flags: [...c.flags].reverse(),
          rfis: [...c.rfis].reverse(),
        };
        expect(runRules(RULESETS.submit, reversed)).toEqual(runRules(RULESETS.submit, c));
      }),
      { numRuns: 300 },
    );
  });
});

describe('domain entry point', () => {
  it('re-exports the rule pipeline', () => {
    expect(domain.runRules).toBe(runRules);
    expect(domain.RULESETS).toBe(RULESETS);
    expect(domain.rangeInsidePackage).toBe(rangeInsidePackage);
    expect(domain.lowerLayerCertified).toBe(lowerLayerCertified);
    expect(domain.notAtRisk).toBe(notAtRisk);
    expect(domain.noOverlapOnLayer).toBe(noOverlapOnLayer);
  });

  it('uses the package fixture of the panel (PKG-1, 0+000 to 20+000)', () => {
    expect(PKG).toMatchObject({ code: 'PKG-1', startM: 0, endM: 20000 });
  });
});
