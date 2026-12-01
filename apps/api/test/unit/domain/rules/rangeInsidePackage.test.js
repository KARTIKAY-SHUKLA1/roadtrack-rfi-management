import { describe, expect, it } from 'vitest';
import { rangeInsidePackage } from '../../../../src/domain/rules/rangeInsidePackage.js';
import { PKG, ctx, r } from './fixtures.js';

describe('rangeInsidePackage: accepted ranges', () => {
  it.each([
    ['a range well inside', r(10000, 10500)],
    ['the whole package [0+000, 20+000)', r(0, 20000)],
    ['the first metre', r(0, 1)],
    ['the last metre', r(19999, 20000)],
  ])('%s', (_label, range) => {
    expect(rangeInsidePackage(ctx({ range }))).toEqual([]);
  });

  it('uses the package bounds, not a fixed 20 km', () => {
    const pkg = { ...PKG, startM: 5000, endM: 6000 };
    expect(rangeInsidePackage(ctx({ pkg, range: r(5000, 6000) }))).toEqual([]);
  });
});

describe('rangeInsidePackage: ranges outside the package', () => {
  it('reports the part beyond the end, with a readable message', () => {
    const [v] = rangeInsidePackage(ctx({ range: r(19990, 20010) }));
    expect(v.code).toBe('RANGE_OUTSIDE_PACKAGE');
    expect(v.message).toBe(
      '19+990 to 20+010 extends outside package PKG-1 (0+000 to 20+000) on 20+000 to 20+010',
    );
    expect(v.details).toEqual({
      range: r(19990, 20010),
      package: r(0, 20000),
      outside: [r(20000, 20010)],
    });
  });

  it('reports the part before the start of the package', () => {
    const pkg = { ...PKG, startM: 1000, endM: 2000 };
    const [v] = rangeInsidePackage(ctx({ pkg, range: r(500, 1500) }));
    expect(v.details.outside).toEqual([r(500, 1000)]);
  });

  it('reports both sides when the range spans the whole package and more', () => {
    const pkg = { ...PKG, startM: 1000, endM: 2000 };
    const [v] = rangeInsidePackage(ctx({ pkg, range: r(500, 2500) }));
    expect(v.details.outside).toEqual([r(500, 1000), r(2000, 2500)]);
    expect(v.message).toMatch(/on 0\+500 to 1\+000, 2\+000 to 2\+500$/);
  });

  it('reports a range entirely outside the package', () => {
    const [v] = rangeInsidePackage(ctx({ range: r(20000, 20500) }));
    expect(v.details.outside).toEqual([r(20000, 20500)]);
  });

  it('falls back to "the package" when the package has no code', () => {
    const pkg = { id: 1, startM: 0, endM: 100 };
    const [v] = rangeInsidePackage(ctx({ pkg, range: r(50, 150) }));
    expect(v.message).toMatch(/extends outside the package \(0\+000 to 0\+100\)/);
  });
});

describe('rangeInsidePackage: invalid ranges are reported, not thrown', () => {
  it.each([
    ['a negative start', r(-1, 10)],
    ['an empty range', r(100, 100)],
    ['a reversed range', r(200, 100)],
    ['a fractional bound', r(0.5, 10)],
    ['text bounds', r('0', '10')],
    ['a missing end', { start: 0 }],
    ['null', null],
    ['chainage text', '10+000 to 10+500'],
  ])('%s -> INVALID_RANGE', (_label, range) => {
    const result = rangeInsidePackage(ctx({ range }));
    expect(result).toHaveLength(1);
    expect(result[0].code).toBe('INVALID_RANGE');
    expect(result[0].message).toBe(
      'The range must be whole metres with start before end (minimum length 1 m)',
    );
  });
});
