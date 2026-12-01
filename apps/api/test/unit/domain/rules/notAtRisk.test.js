import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { notAtRisk } from '../../../../src/domain/rules/notAtRisk.js';
import { L, ctx, flag, r, seg } from './fixtures.js';

// The RFI under test is on WMM, range [10000, 10500), asOf 1000 (fixtures).

describe('notAtRisk: no risk', () => {
  it('passes when there are no flags', () => {
    expect(notAtRisk(ctx())).toEqual([]);
  });

  it('ignores flags outside the range, including touching ones (half-open)', () => {
    const c = ctx({
      flags: [flag('before', L.WMM, 9000, 10000), flag('after', L.WMM, 10500, 11000)],
    });
    expect(notAtRisk(c)).toEqual([]);
  });

  it("ignores flags on other layers (the lower layer is lowerLayerCertified's job)", () => {
    const c = ctx({ flags: [flag('gsb', L.GSB, 10000, 10500), flag('dbm', L.DBM, 10000, 10500)] });
    expect(notAtRisk(c)).toEqual([]);
  });

  it('ignores resolved flags', () => {
    const c = ctx({ flags: [flag('F', L.WMM, 10100, 10300, 10, 500)] });
    expect(notAtRisk(c)).toEqual([]);
  });

  it('returns nothing for an invalid range (rangeInsidePackage reports it)', () => {
    expect(notAtRisk(ctx({ range: r(10, 10), flags: [flag('F', L.WMM, 0, 100)] }))).toEqual([]);
  });
});

describe('notAtRisk: open flags block', () => {
  it('reports a flag partly overlapping the range, only within the range', () => {
    const [v] = notAtRisk(ctx({ flags: [flag('F4', L.WMM, 10300, 10700)] }));
    expect(v.code).toBe('AT_RISK');
    expect(v.message).toBe('WMM is at risk on 10+300 to 10+500');
    expect(v.details).toEqual({ layer: 'WMM', atRisk: [r(10300, 10500)] });
  });

  it('merges several flags and lists every stretch in chainage order', () => {
    const c = ctx({
      range: r(10000, 11000),
      flags: [
        flag('F3', L.WMM, 10800, 10900),
        flag('F1', L.WMM, 10100, 10300),
        flag('F2', L.WMM, 10250, 10400),
      ],
    });
    const [v] = notAtRisk(c);
    expect(v.details.atRisk).toEqual([r(10100, 10400), r(10800, 10900)]);
    expect(v.message).toBe('WMM is at risk on 10+100 to 10+400, 10+800 to 10+900');
  });

  it('counts duplicate flags once', () => {
    const c = ctx({ flags: [flag('F2', L.WMM, 10100, 10300), flag('F7', L.WMM, 10100, 10300)] });
    expect(notAtRisk(c)[0].details.atRisk).toEqual([r(10100, 10300)]);
  });

  it('a flag covering the whole range reports the whole range', () => {
    const [v] = notAtRisk(ctx({ flags: [flag('F', L.WMM, 0, 20000)] }));
    expect(v.details.atRisk).toEqual([r(10000, 10500)]);
  });

  it('blocks whether or not the flagged metres were approved (open RFIs can be flagged too)', () => {
    const onApproved = ctx({
      segments: [seg('W', L.WMM, 10000, 10500)],
      flags: [flag('F', L.WMM, 10000, 10100)],
    });
    const onUnapproved = ctx({ flags: [flag('F', L.WMM, 10000, 10100)] });
    expect(notAtRisk(onApproved)).toHaveLength(1);
    expect(notAtRisk(onUnapproved)).toHaveLength(1);
  });
});

describe('notAtRisk: as-of boundaries (same semantics as coverage, M1.6)', () => {
  const F = (raisedAt, resolvedAt = null) => [flag('F', L.WMM, 10100, 10300, raisedAt, resolvedAt)];

  it('a flag raised exactly at asOf counts', () => {
    expect(notAtRisk(ctx({ asOf: 1000, flags: F(1000) }))).toHaveLength(1);
  });

  it('a flag raised after asOf does not count yet', () => {
    expect(notAtRisk(ctx({ asOf: 999, flags: F(1000) }))).toEqual([]);
  });

  it('a flag resolved exactly at asOf no longer counts', () => {
    expect(notAtRisk(ctx({ asOf: 1000, flags: F(10, 1000) }))).toEqual([]);
  });

  it('a flag resolved after asOf still counts', () => {
    expect(notAtRisk(ctx({ asOf: 1000, flags: F(10, 1001) }))).toHaveLength(1);
  });
});

// Per-metre model written from BR-52: a metre of the range is at risk when an
// open flag of the same layer covers it.
describe('notAtRisk (property)', () => {
  const U = 300;
  const rangeArb = fc
    .tuple(fc.integer({ min: 0, max: U - 1 }), fc.integer({ min: 1, max: 120 }))
    .map(([start, len]) => r(start, Math.min(start + len, U)));
  const flagSpecArb = fc.record({
    range: rangeArb,
    layerId: fc.constantFrom(L.GSB, L.WMM),
    raisedAt: fc.integer({ min: 0, max: 20 }),
    resolveAfter: fc.option(fc.integer({ min: 0, max: 10 }), { nil: null }),
  });

  it('reports exactly the metres of the range covered by open flags of the layer', () => {
    fc.assert(
      fc.property(
        rangeArb,
        fc.array(flagSpecArb, { maxLength: 6 }),
        fc.integer({ min: 0, max: 30 }),
        (range, specs, asOf) => {
          const flags = specs.map((s, i) =>
            flag(
              `F${i}`,
              s.layerId,
              s.range.start,
              s.range.end,
              s.raisedAt,
              s.resolveAfter === null ? null : s.raisedAt + s.resolveAfter,
            ),
          );
          const result = notAtRisk(ctx({ layerId: L.WMM, range, asOf, flags }));
          const expected = [];
          for (let m = range.start; m < range.end; m += 1) {
            const covered = flags.some(
              (f) =>
                f.layerId === L.WMM &&
                f.raisedAt <= asOf &&
                (f.resolvedAt === null || f.resolvedAt > asOf) &&
                f.range.start <= m &&
                m < f.range.end,
            );
            if (covered) expected.push(m);
          }
          const reported = [];
          for (const x of result[0]?.details.atRisk ?? []) {
            for (let m = x.start; m < x.end; m += 1) reported.push(m);
          }
          expect(reported).toEqual(expected);
          expect(result.length).toBe(expected.length ? 1 : 0);
        },
      ),
      { numRuns: 500 },
    );
  });
});
