// Property-based tests: fast-check generates thousands of random range lists
// and every operation is compared with a deliberately simple reference model
// (one boolean per metre). If the fast implementation ever disagrees with the
// slow, obviously correct model, fast-check shrinks the input to a minimal
// counter-example.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  contains,
  intersect,
  normalize,
  overlaps,
  subtract,
  totalLength,
  union,
} from '../src/intervals.js';

// A small universe makes overlaps, touching and nesting very likely.
const UNIVERSE = 300;
const RUNS = { numRuns: 500 };

const rangeArb = fc
  .tuple(fc.integer({ min: 0, max: UNIVERSE - 1 }), fc.integer({ min: 1, max: 60 }))
  .map(([start, len]) => ({ start, end: Math.min(start + len, UNIVERSE) }));
const listArb = fc.array(rangeArb, { maxLength: 12 });

// ----- reference model: boolean per metre -----
function toBits(list) {
  const bits = new Array(UNIVERSE).fill(false);
  for (const { start, end } of list) for (let m = start; m < end; m += 1) bits[m] = true;
  return bits;
}
const count = (bits) => bits.filter(Boolean).length;
const combine = (a, b, op) => a.map((x, i) => op(x, b[i]));

function isNormalized(list) {
  return list.every(
    (rg, i) => rg.start < rg.end && (i === 0 || list[i - 1].end < rg.start), // strictly apart: no overlap, no touching
  );
}

describe('normalize (properties)', () => {
  it('covers exactly the same metres as its input', () => {
    fc.assert(
      fc.property(listArb, (list) => {
        expect(toBits(normalize(list))).toEqual(toBits(list));
      }),
      RUNS,
    );
  });

  it('returns sorted ranges with no overlaps and no touching neighbours', () => {
    fc.assert(
      fc.property(listArb, (list) => isNormalized(normalize(list))),
      RUNS,
    );
  });

  it('is idempotent', () => {
    fc.assert(
      fc.property(listArb, (list) => {
        expect(normalize(normalize(list))).toEqual(normalize(list));
      }),
      RUNS,
    );
  });

  it('does not depend on input order', () => {
    fc.assert(
      fc.property(listArb, (list) => {
        expect(normalize([...list].reverse())).toEqual(normalize(list));
      }),
      RUNS,
    );
  });

  it('never mutates its input', () => {
    fc.assert(
      fc.property(listArb, (list) => {
        const snapshot = JSON.stringify(list);
        normalize(list);
        return JSON.stringify(list) === snapshot;
      }),
      RUNS,
    );
  });
});

describe('union (properties)', () => {
  it('matches the model: metre in a OR b', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => {
        expect(toBits(union(a, b))).toEqual(combine(toBits(a), toBits(b), (x, y) => x || y));
      }),
      RUNS,
    );
  });

  it('is commutative, associative and idempotent, with [] as identity', () => {
    fc.assert(
      fc.property(listArb, listArb, listArb, (a, b, c) => {
        expect(union(a, b)).toEqual(union(b, a));
        expect(union(union(a, b), c)).toEqual(union(a, union(b, c)));
        expect(union(a, a)).toEqual(normalize(a));
        expect(union(a, [])).toEqual(normalize(a));
      }),
      RUNS,
    );
  });

  it('always returns a normalized list', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => isNormalized(union(a, b))),
      RUNS,
    );
  });
});

describe('intersect (properties)', () => {
  it('matches the model: metre in a AND b', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => {
        expect(toBits(intersect(a, b))).toEqual(combine(toBits(a), toBits(b), (x, y) => x && y));
      }),
      RUNS,
    );
  });

  it('is commutative, and intersecting with [] gives []', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => {
        expect(intersect(a, b)).toEqual(intersect(b, a));
        expect(intersect(a, [])).toEqual([]);
      }),
      RUNS,
    );
  });

  it('is never longer than either input and always normalized', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => {
        const len = totalLength(intersect(a, b));
        return len <= totalLength(a) && len <= totalLength(b) && isNormalized(intersect(a, b));
      }),
      RUNS,
    );
  });
});

describe('subtract (properties)', () => {
  it('matches the model: metre in a AND NOT in b', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => {
        expect(toBits(subtract(a, b))).toEqual(combine(toBits(a), toBits(b), (x, y) => x && !y));
      }),
      RUNS,
    );
  });

  it('never double-counts: length(a - b) = length(a) - length(a ∩ b)', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => {
        return totalLength(subtract(a, b)) === totalLength(a) - totalLength(intersect(a, b));
      }),
      RUNS,
    );
  });

  it('removing duplicated or overlapping pieces of b once is the same as removing their union', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => {
        expect(subtract(a, [...b, ...b])).toEqual(subtract(a, normalize(b)));
      }),
      RUNS,
    );
  });

  it('(a - b) and (a ∩ b) split a exactly: disjoint, and together they rebuild a', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => {
        const diff = subtract(a, b);
        const common = intersect(a, b);
        expect(intersect(diff, common)).toEqual([]);
        expect(intersect(diff, b)).toEqual([]);
        expect(union(diff, common)).toEqual(normalize(a));
      }),
      RUNS,
    );
  });

  it('satisfies a - [] = a, a - a = [] and always returns a normalized list', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => {
        expect(subtract(a, [])).toEqual(normalize(a));
        expect(subtract(a, a)).toEqual([]);
        return isNormalized(subtract(a, b));
      }),
      RUNS,
    );
  });
});

describe('totalLength (properties)', () => {
  it('equals the number of covered metres in the model', () => {
    fc.assert(
      fc.property(listArb, (list) => totalLength(list) === count(toBits(list))),
      RUNS,
    );
  });

  it('is at most the sum of individual lengths (overlaps counted once)', () => {
    fc.assert(
      fc.property(listArb, (list) => {
        const naive = list.reduce((s, x) => s + (x.end - x.start), 0);
        return totalLength(list) <= naive;
      }),
      RUNS,
    );
  });

  it('obeys inclusion-exclusion: |a ∪ b| = |a| + |b| - |a ∩ b|', () => {
    fc.assert(
      fc.property(listArb, listArb, (a, b) => {
        return (
          totalLength(union(a, b)) ===
          totalLength(a) + totalLength(b) - totalLength(intersect(a, b))
        );
      }),
      RUNS,
    );
  });
});

describe('overlaps and contains (properties)', () => {
  it('overlaps(x, y) is true exactly when x and y share a metre, and is symmetric', () => {
    fc.assert(
      fc.property(rangeArb, rangeArb, (x, y) => {
        const shared = intersect([x], [y]).length > 0;
        return overlaps(x, y) === shared && overlaps(y, x) === shared;
      }),
      RUNS,
    );
  });

  it('contains(outer, inner) is true exactly when inner - outer is empty', () => {
    fc.assert(
      fc.property(rangeArb, rangeArb, (outer, inner) => {
        return contains(outer, inner) === (subtract([inner], [outer]).length === 0);
      }),
      RUNS,
    );
  });

  it('a range always contains and overlaps itself; touching ranges never overlap', () => {
    fc.assert(
      fc.property(rangeArb, fc.integer({ min: 1, max: 50 }), (x, len) => {
        const next = { start: x.end, end: x.end + len };
        return contains(x, x) && overlaps(x, x) && !overlaps(x, next);
      }),
      RUNS,
    );
  });
});
