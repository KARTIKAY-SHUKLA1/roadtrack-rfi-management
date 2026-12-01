import { describe, expect, it } from 'vitest';
import { lowerLayerCertified } from '../../../../src/domain/rules/lowerLayerCertified.js';
import { L, ctx, flag, r, rev, seg } from './fixtures.js';

const GSB_PANEL = [seg('G-a', L.GSB, 10000, 10500), seg('G-b', L.GSB, 10700, 11000)];

describe('lowerLayerCertified: no prerequisite or fully certified', () => {
  it('the bottom layer (Embankment) needs nothing below it', () => {
    expect(lowerLayerCertified(ctx({ layerId: L.EMBANKMENT, range: r(0, 20000) }))).toEqual([]);
  });

  it('passes when the lower layer is certified over the whole range', () => {
    const c = ctx({ range: r(10000, 10500), segments: GSB_PANEL });
    expect(lowerLayerCertified(c)).toEqual([]);
  });

  it('accepts several lower-layer segments that together cover the range', () => {
    const c = ctx({
      range: r(10000, 10600),
      segments: [
        seg('a', L.GSB, 10000, 10200),
        seg('b', L.GSB, 10200, 10450),
        seg('c', L.GSB, 10400, 10600),
      ],
    });
    expect(lowerLayerCertified(c)).toEqual([]);
  });

  it('checks only the layer DIRECTLY below (DBM needs WMM, not GSB)', () => {
    const onlyGsb = ctx({ layerId: L.DBM, range: r(0, 100), segments: [seg('g', L.GSB, 0, 100)] });
    expect(lowerLayerCertified(onlyGsb)[0].details.layer).toBe('WMM');
    const withWmm = ctx({ layerId: L.DBM, range: r(0, 100), segments: [seg('w', L.WMM, 0, 100)] });
    expect(lowerLayerCertified(withWmm)).toEqual([]);
  });
});

describe('lowerLayerCertified: missing stretches', () => {
  it('panel scenario: WMM on 10+000 to 11+000 is refused naming 10+500 to 10+700', () => {
    const [v] = lowerLayerCertified(ctx({ range: r(10000, 11000), segments: GSB_PANEL }));
    expect(v.code).toBe('LAYER_NOT_CERTIFIED');
    expect(v.message).toBe('GSB not approved on 10+500 to 10+700');
    expect(v.details).toEqual({
      layer: 'GSB',
      layerId: L.GSB,
      missing: [r(10500, 10700)],
      atRisk: [],
    });
  });

  it('lists every missing stretch in chainage order', () => {
    const c = ctx({
      range: r(9000, 12000),
      segments: [seg('b', L.GSB, 11000, 11500), seg('a', L.GSB, 9500, 10000)],
    });
    const [v] = lowerLayerCertified(c);
    expect(v.details.missing).toEqual([r(9000, 9500), r(10000, 11000), r(11500, 12000)]);
    expect(v.message).toBe(
      'GSB not approved on 9+000 to 9+500, 10+000 to 11+000, 11+500 to 12+000',
    );
  });

  it('nothing approved at all: the whole range is missing', () => {
    const [v] = lowerLayerCertified(ctx({ range: r(10000, 10500) }));
    expect(v.details.missing).toEqual([r(10000, 10500)]);
  });

  it('a revocation makes its metres missing again', () => {
    const c = ctx({
      range: r(10000, 10500),
      segments: [seg('G1', L.GSB, 10000, 10500)],
      revocations: [rev('V1', 'G1', L.GSB, 10100, 10300, 10)],
    });
    expect(lowerLayerCertified(c)[0].message).toBe('GSB not approved on 10+100 to 10+300');
  });

  it('a re-approval after the revocation restores certification', () => {
    const c = ctx({
      range: r(10000, 10500),
      segments: [seg('G1', L.GSB, 10000, 10500), seg('G1R1', L.GSB, 10100, 10300, 20)],
      revocations: [rev('V1', 'G1', L.GSB, 10100, 10300, 10)],
    });
    expect(lowerLayerCertified(c)).toEqual([]);
  });

  it('respects as-of: an approval made after asOf does not count yet', () => {
    const segments = [seg('G', L.GSB, 10000, 10500, 2000)];
    expect(lowerLayerCertified(ctx({ segments, asOf: 1999 }))).toHaveLength(1);
    expect(lowerLayerCertified(ctx({ segments, asOf: 2000 }))).toEqual([]);
  });
});

describe('lowerLayerCertified: at-risk stretches', () => {
  it('approved but flagged metres are reported as at risk, not missing', () => {
    const c = ctx({
      range: r(10000, 10500),
      segments: [seg('G', L.GSB, 10000, 10500)],
      flags: [flag('F', L.GSB, 10100, 10300)],
    });
    const [v] = lowerLayerCertified(c);
    expect(v.code).toBe('LAYER_NOT_CERTIFIED');
    expect(v.message).toBe('GSB approval at risk on 10+100 to 10+300');
    expect(v.details).toEqual({
      layer: 'GSB',
      layerId: L.GSB,
      missing: [],
      atRisk: [r(10100, 10300)],
    });
  });

  it('reports missing and at-risk stretches together, in two sentences', () => {
    const c = ctx({
      range: r(10000, 11000),
      segments: GSB_PANEL,
      flags: [flag('F', L.GSB, 10100, 10300), flag('F2', L.GSB, 10800, 10900)],
    });
    const [v] = lowerLayerCertified(c);
    expect(v.details.missing).toEqual([r(10500, 10700)]);
    expect(v.details.atRisk).toEqual([r(10100, 10300), r(10800, 10900)]);
    expect(v.message).toBe(
      'GSB not approved on 10+500 to 10+700. GSB approval at risk on 10+100 to 10+300, 10+800 to 10+900',
    );
  });

  it('a flag on metres that were never approved counts as missing, not at risk', () => {
    const c = ctx({ range: r(10000, 10200), flags: [flag('F', L.GSB, 10000, 10200)] });
    const [v] = lowerLayerCertified(c);
    expect(v.details).toMatchObject({ missing: [r(10000, 10200)], atRisk: [] });
  });

  it('a resolved flag no longer blocks', () => {
    const c = ctx({
      segments: [seg('G', L.GSB, 10000, 10500)],
      flags: [flag('F', L.GSB, 10100, 10300, 10, 500)],
      asOf: 500,
    });
    expect(lowerLayerCertified(c)).toEqual([]);
  });

  it('flags on the requested layer itself do not affect the lower-layer check', () => {
    const c = ctx({
      segments: [seg('G', L.GSB, 10000, 10500)],
      flags: [flag('F', L.WMM, 10000, 10500)],
    });
    expect(lowerLayerCertified(c)).toEqual([]);
  });
});

describe('lowerLayerCertified: invalid range', () => {
  it('returns nothing; rangeInsidePackage reports it', () => {
    expect(lowerLayerCertified(ctx({ range: r(5, 5) }))).toEqual([]);
  });
});
