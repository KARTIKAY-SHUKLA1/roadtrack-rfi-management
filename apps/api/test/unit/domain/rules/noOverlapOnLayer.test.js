import { describe, expect, it } from 'vitest';
import { noOverlapOnLayer } from '../../../../src/domain/rules/noOverlapOnLayer.js';
import { L, ctx, flag, r, rev, rfi, seg } from './fixtures.js';

describe('noOverlapOnLayer: nothing reserved', () => {
  it('passes on an empty layer', () => {
    expect(noOverlapOnLayer(ctx())).toEqual([]);
  });

  it.each(['DRAFT', 'REJECTED', 'REVOKED', 'APPROVED', 'PARTLY_APPROVED'])(
    'an RFI in status %s does not reserve its range through its status',
    (status) => {
      const c = ctx({ rfis: [rfi('other', L.WMM, status, 10000, 10500)] });
      expect(noOverlapOnLayer(c)).toEqual([]);
    },
  );

  it('ignores open RFIs on other layers', () => {
    const c = ctx({ rfis: [rfi('gsb', L.GSB, 'SUBMITTED', 10000, 10500)] });
    expect(noOverlapOnLayer(c)).toEqual([]);
  });

  it('never compares the RFI with itself', () => {
    const c = ctx({ rfiId: 'me', rfis: [rfi('me', L.WMM, 'SUBMITTED', 10000, 10500)] });
    expect(noOverlapOnLayer(c)).toEqual([]);
  });

  it('touching ranges do not overlap (half-open)', () => {
    const c = ctx({
      range: r(10000, 10500),
      segments: [seg('W', L.WMM, 10500, 10700)],
      rfis: [rfi('before', L.WMM, 'SUBMITTED', 9500, 10000)],
    });
    expect(noOverlapOnLayer(c)).toEqual([]);
  });

  it('revoked metres are free for rework', () => {
    const c = ctx({
      range: r(10100, 10300),
      segments: [seg('W1', L.WMM, 10000, 10500)],
      revocations: [rev('V', 'W1', L.WMM, 10100, 10300, 10)],
    });
    expect(noOverlapOnLayer(c)).toEqual([]);
  });

  it('approvals on other layers do not count', () => {
    const c = ctx({ segments: [seg('G', L.GSB, 10000, 10500)] });
    expect(noOverlapOnLayer(c)).toEqual([]);
  });
});

describe('noOverlapOnLayer: open RFIs reserve their range', () => {
  it.each(['SUBMITTED', 'SCHEDULED', 'INSPECTED'])('an RFI in status %s blocks', (status) => {
    const c = ctx({ rfis: [rfi('R7', L.WMM, status, 10400, 10800)] });
    const [v] = noOverlapOnLayer(c);
    expect(v.code).toBe('OVERLAP');
    expect(v.message).toBe(`Overlaps open WMM RFI R7 (${status}) on 10+400 to 10+500`);
    expect(v.details).toEqual({
      layer: 'WMM',
      rfiId: 'R7',
      status,
      overlap: [r(10400, 10500)],
    });
  });

  it('reports every conflicting RFI, in chainage order', () => {
    const c = ctx({
      range: r(10000, 11000),
      rfis: [
        rfi('late', L.WMM, 'INSPECTED', 10800, 10900),
        rfi('early', L.WMM, 'SUBMITTED', 9900, 10100),
        rfi('draft', L.WMM, 'DRAFT', 10000, 11000),
      ],
    });
    expect(noOverlapOnLayer(c).map((v) => v.details.rfiId)).toEqual(['early', 'late']);
  });
});

describe('noOverlapOnLayer: deterministic order', () => {
  it('conflicting RFIs starting at the same metre are ordered by id', () => {
    const rfis = [
      rfi('Rc', L.WMM, 'SUBMITTED', 10000, 10100),
      rfi('Ra', L.WMM, 'SCHEDULED', 10000, 10200),
      rfi('Rb', L.WMM, 'INSPECTED', 10000, 10300),
    ];
    for (const order of [rfis, [...rfis].reverse()]) {
      expect(noOverlapOnLayer(ctx({ rfis: order })).map((v) => v.details.rfiId)).toEqual([
        'Ra',
        'Rb',
        'Rc',
      ]);
    }
  });
});

describe('noOverlapOnLayer: approved coverage', () => {
  it('blocks a range overlapping effective approved coverage', () => {
    const c = ctx({ range: r(10200, 10800), segments: [seg('W', L.WMM, 10000, 10500)] });
    const [v] = noOverlapOnLayer(c);
    expect(v.code).toBe('OVERLAP');
    expect(v.message).toBe('WMM is already approved on 10+200 to 10+500');
    expect(v.details).toEqual({ layer: 'WMM', approved: [r(10200, 10500)] });
  });

  it('at-risk approved metres still block: the work physically exists', () => {
    const c = ctx({
      range: r(10100, 10300),
      segments: [seg('W', L.WMM, 10000, 10500)],
      flags: [flag('F', L.WMM, 10100, 10300)],
    });
    expect(noOverlapOnLayer(c)[0].details.approved).toEqual([r(10100, 10300)]);
  });

  it('lists approved overlap first, then RFIs', () => {
    const c = ctx({
      range: r(10000, 11000),
      segments: [seg('W', L.WMM, 10600, 10700)],
      rfis: [rfi('R1', L.WMM, 'SUBMITTED', 10000, 10100)],
    });
    const result = noOverlapOnLayer(c);
    expect(result.map((v) => v.details.rfiId ?? 'approved')).toEqual(['approved', 'R1']);
  });
});

describe('noOverlapOnLayer: invalid range', () => {
  it('returns nothing; rangeInsidePackage reports it', () => {
    expect(noOverlapOnLayer(ctx({ range: null }))).toEqual([]);
  });
});
