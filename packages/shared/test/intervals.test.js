import { describe, expect, it } from 'vitest';
import {
  IntervalError,
  contains,
  intersect,
  isRange,
  makeRange,
  normalize,
  overlaps,
  rangeLength,
  subtract,
  totalLength,
  union,
} from '../src/intervals.js';
import { MAX_CHAINAGE_M } from '../src/chainage.js';
import * as shared from '../src/index.js';

const r = (start, end) => ({ start, end });

describe('makeRange', () => {
  it('creates a frozen half-open range', () => {
    const range = makeRange(10000, 10500);
    expect(range).toEqual({ start: 10000, end: 10500 });
    expect(Object.isFrozen(range)).toBe(true);
  });

  it.each([
    [0, 1],
    [0, 20000],
    [MAX_CHAINAGE_M - 1, MAX_CHAINAGE_M],
  ])('accepts the boundary range [%i, %i)', (start, end) => {
    expect(makeRange(start, end)).toEqual({ start, end });
  });

  it.each([
    ['empty (start = end)', 100, 100],
    ['reversed', 200, 100],
    ['negative start', -1, 10],
    ['end above 999+999', 0, MAX_CHAINAGE_M + 1],
    ['fractional start', 0.5, 10],
    ['fractional end', 0, 10.5],
    ['NaN', Number.NaN, 10],
    ['Infinity', 0, Number.POSITIVE_INFINITY],
    ['string bound', '0', 10],
    ['missing end', 0, undefined],
    ['bigint', 0n, 10n],
  ])('rejects %s', (_label, start, end) => {
    expect(() => makeRange(start, end)).toThrow(IntervalError);
  });

  it('reports a stable error code and a readable message', () => {
    try {
      makeRange(5, 5);
      expect.unreachable();
    } catch (err) {
      expect(err.code).toBe('INVALID_RANGE');
      expect(err.name).toBe('IntervalError');
      expect(err.message).toMatch(/minimum length 1 m/);
    }
  });
});

describe('isRange and rangeLength', () => {
  it('recognises valid and invalid ranges without throwing', () => {
    expect(isRange(r(0, 1))).toBe(true);
    expect(isRange(r(1, 1))).toBe(false);
    expect(isRange(null)).toBe(false);
    expect(isRange([0, 1])).toBe(false);
    expect(isRange('0+000 to 0+001')).toBe(false);
  });

  it('measures a single range as end - start', () => {
    expect(rangeLength(r(10000, 10300))).toBe(300);
    expect(rangeLength(r(0, 1))).toBe(1);
    expect(() => rangeLength(r(5, 2))).toThrow(IntervalError);
  });
});

describe('normalize', () => {
  it('returns an empty list for empty input', () => {
    expect(normalize([])).toEqual([]);
  });

  it('sorts unsorted input', () => {
    expect(normalize([r(500, 600), r(0, 100), r(200, 300)])).toEqual([
      r(0, 100),
      r(200, 300),
      r(500, 600),
    ]);
  });

  it('merges overlapping ranges', () => {
    expect(normalize([r(0, 100), r(50, 150)])).toEqual([r(0, 150)]);
  });

  it('merges TOUCHING ranges, since they leave no gap', () => {
    expect(normalize([r(10000, 10500), r(10500, 10700)])).toEqual([r(10000, 10700)]);
  });

  it('keeps ranges separated by a gap of one metre', () => {
    expect(normalize([r(0, 10), r(11, 20)])).toEqual([r(0, 10), r(11, 20)]);
  });

  it('absorbs nested and duplicate ranges', () => {
    expect(normalize([r(0, 100), r(20, 30), r(0, 100), r(40, 100)])).toEqual([r(0, 100)]);
  });

  it('chains several overlaps into one range', () => {
    expect(normalize([r(0, 10), r(5, 20), r(18, 30), r(30, 31)])).toEqual([r(0, 31)]);
  });

  it('does not mutate its input and returns frozen results', () => {
    const input = [r(50, 60), r(0, 10)];
    const snapshot = JSON.parse(JSON.stringify(input));
    const out = normalize(input);
    expect(input).toEqual(snapshot);
    expect(Object.isFrozen(out)).toBe(true);
    expect(out.every(Object.isFrozen)).toBe(true);
  });

  it.each([
    ['not an array', r(0, 1)],
    ['contains an invalid range', [r(0, 1), r(5, 5)]],
    ['contains null', [null]],
  ])('rejects input that is %s', (_label, input) => {
    expect(() => normalize(input)).toThrow(IntervalError);
  });
});

describe('union', () => {
  it('combines two lists and counts shared metres once', () => {
    expect(union([r(0, 100)], [r(50, 200)])).toEqual([r(0, 200)]);
  });

  it('handles empty lists', () => {
    expect(union([], [])).toEqual([]);
    expect(union([r(0, 1)], [])).toEqual([r(0, 1)]);
    expect(union([], [r(0, 1)])).toEqual([r(0, 1)]);
  });

  it('keeps disjoint ranges apart and merges touching ones', () => {
    expect(union([r(0, 10), r(30, 40)], [r(10, 20), r(50, 60)])).toEqual([
      r(0, 20),
      r(30, 40),
      r(50, 60),
    ]);
  });

  it('rejects a non-array argument', () => {
    expect(() => union([], r(0, 1))).toThrow(IntervalError);
  });
});

describe('intersect', () => {
  it('returns the shared metres', () => {
    expect(intersect([r(0, 100)], [r(50, 150)])).toEqual([r(50, 100)]);
  });

  it('returns nothing for touching ranges', () => {
    expect(intersect([r(0, 10)], [r(10, 20)])).toEqual([]);
  });

  it('returns nothing for disjoint ranges or empty input', () => {
    expect(intersect([r(0, 10)], [r(20, 30)])).toEqual([]);
    expect(intersect([], [r(0, 10)])).toEqual([]);
    expect(intersect([r(0, 10)], [])).toEqual([]);
  });

  it('returns the inner range when one is nested in the other', () => {
    expect(intersect([r(0, 100)], [r(20, 30)])).toEqual([r(20, 30)]);
  });

  it('collects several pieces from multi-range lists', () => {
    expect(intersect([r(0, 100), r(200, 300)], [r(50, 250)])).toEqual([r(50, 100), r(200, 250)]);
  });

  it('cuts a revoked stretch out of approved coverage (cascade example)', () => {
    // revoked GSB [10100,10300) against an upper-layer RFI on [10000,10500)
    expect(intersect([r(10100, 10300)], [r(10000, 10500)])).toEqual([r(10100, 10300)]);
  });
});

describe('subtract', () => {
  it('reproduces the panel scenario gap: WMM 10+000-11+000 minus approved GSB', () => {
    const requested = [r(10000, 11000)];
    const gsbApproved = [r(10000, 10500), r(10700, 11000)];
    expect(subtract(requested, gsbApproved)).toEqual([r(10500, 10700)]);
  });

  it('returns the whole range when nothing is removed', () => {
    expect(subtract([r(0, 100)], [])).toEqual([r(0, 100)]);
    expect(subtract([r(0, 100)], [r(200, 300)])).toEqual([r(0, 100)]);
  });

  it('returns nothing when fully covered', () => {
    expect(subtract([r(10, 20)], [r(0, 100)])).toEqual([]);
    expect(subtract([], [r(0, 100)])).toEqual([]);
  });

  it('splits a range into two pieces when the middle is removed', () => {
    expect(subtract([r(10000, 10500)], [r(10200, 10300)])).toEqual([
      r(10000, 10200),
      r(10300, 10500),
    ]);
  });

  it('removes a prefix or a suffix', () => {
    expect(subtract([r(10000, 10500)], [r(10000, 10300)])).toEqual([r(10300, 10500)]);
    expect(subtract([r(10000, 10500)], [r(10300, 10500)])).toEqual([r(10000, 10300)]);
  });

  it('treats touching ranges as not overlapping', () => {
    expect(subtract([r(0, 10)], [r(10, 20)])).toEqual([r(0, 10)]);
  });

  it('never double-subtracts overlapping or duplicate pieces of b', () => {
    // three flags, two identical: the risk set is 300 m, not 500 m
    const flags = [r(10100, 10300), r(10300, 10400), r(10100, 10300)];
    const approved = [r(10000, 10400)];
    const remaining = subtract(approved, flags);
    expect(remaining).toEqual([r(10000, 10100)]);
    expect(totalLength(remaining)).toBe(100);
  });

  it('handles many holes across several pieces', () => {
    expect(subtract([r(0, 50), r(60, 100)], [r(5, 10), r(20, 65), r(70, 75), r(99, 200)])).toEqual([
      r(0, 5),
      r(10, 20),
      r(65, 70),
      r(75, 99),
    ]);
  });
});

describe('totalLength', () => {
  it('is 0 for an empty list', () => {
    expect(totalLength([])).toBe(0);
  });

  it('counts overlapping metres once', () => {
    expect(totalLength([r(0, 100), r(50, 150)])).toBe(150);
    expect(totalLength([r(0, 100), r(0, 100)])).toBe(100);
  });

  it('sums disjoint ranges', () => {
    expect(totalLength([r(10000, 10500), r(10700, 11000)])).toBe(800);
  });

  it('gives the panel scenario partial approval as 300 m', () => {
    expect(totalLength([r(10000, 10300)])).toBe(300);
  });
});

describe('overlaps', () => {
  it.each([
    ['overlapping', r(0, 100), r(50, 150), true],
    ['nested', r(0, 100), r(20, 30), true],
    ['identical', r(0, 100), r(0, 100), true],
    ['touching', r(10000, 10500), r(10500, 10700), false],
    ['disjoint', r(0, 10), r(20, 30), false],
    ['one metre shared', r(0, 11), r(10, 20), true],
  ])('%s -> %s', (_label, a, b, expected) => {
    expect(overlaps(a, b)).toBe(expected);
    expect(overlaps(b, a)).toBe(expected);
  });

  it('rejects invalid ranges', () => {
    expect(() => overlaps(r(0, 0), r(0, 1))).toThrow(IntervalError);
  });
});

describe('contains', () => {
  it.each([
    ['nested', r(0, 100), r(20, 30), true],
    ['identical', r(0, 100), r(0, 100), true],
    ['same start', r(0, 100), r(0, 50), true],
    ['same end', r(0, 100), r(50, 100), true],
    ['sticks out at the end', r(0, 100), r(50, 101), false],
    ['sticks out at the start', r(10, 100), r(9, 50), false],
    ['outer inside inner', r(20, 30), r(0, 100), false],
    ['disjoint', r(0, 10), r(20, 30), false],
  ])('%s -> %s', (_label, outer, inner, expected) => {
    expect(contains(outer, inner)).toBe(expected);
  });

  it('rejects invalid ranges', () => {
    expect(() => contains(r(0, 10), r(5, 5))).toThrow(IntervalError);
  });
});

describe('package entry point', () => {
  it('re-exports the interval API from @roadtrack/shared', () => {
    for (const name of [
      'IntervalError',
      'makeRange',
      'isRange',
      'rangeLength',
      'normalize',
      'union',
      'intersect',
      'subtract',
      'totalLength',
      'overlaps',
      'contains',
    ]) {
      expect(shared[name]).toBeTypeOf('function');
    }
  });
});
