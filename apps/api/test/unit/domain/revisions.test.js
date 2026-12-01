import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ERROR_CODES, totalLength, union } from '@roadtrack/shared';
import {
  formatRfiNumber,
  nextRevisionNumbers,
  planRevisionChildren,
  splitLeftovers,
  validatePartialApproval,
} from '../../../src/domain/revisions.js';
import { DomainError } from '../../../src/domain/errors.js';
import * as domain from '../../../src/domain/index.js';

const r = (start, end) => ({ start, end });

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

const rfi = (over = {}) => ({
  id: 'R0',
  packageId: 1,
  layerId: 4,
  serial: 3,
  revision: 0,
  parentId: null,
  rootId: 'R0',
  origin: 'NEW',
  status: 'INSPECTED',
  range: r(10000, 10500),
  companyId: 10,
  version: 1,
  ...over,
});

// ===========================================================================
// Numbering (BR-20, §8)
// ===========================================================================
describe('formatRfiNumber', () => {
  it('writes the original (revision 0) without a suffix', () => {
    expect(
      formatRfiNumber({ packageCode: 'PKG-1', layerCode: 'GSB', serial: 42, revision: 0 }),
    ).toBe('PKG-1/GSB/0042');
  });

  it('adds /R<n> for revisions', () => {
    expect(
      formatRfiNumber({ packageCode: 'PKG-1', layerCode: 'GSB', serial: 42, revision: 1 }),
    ).toBe('PKG-1/GSB/0042/R1');
    expect(
      formatRfiNumber({ packageCode: 'PKG-1', layerCode: 'WMM', serial: 3, revision: 12 }),
    ).toBe('PKG-1/WMM/0003/R12');
  });

  it('pads the serial to at least four digits without truncating larger serials', () => {
    const n = (serial) =>
      formatRfiNumber({ packageCode: 'P', layerCode: 'L', serial, revision: 0 });
    expect(n(1)).toBe('P/L/0001');
    expect(n(9999)).toBe('P/L/9999');
    expect(n(12345)).toBe('P/L/12345');
  });

  it.each([
    [
      'empty packageCode',
      { packageCode: '', layerCode: 'GSB', serial: 1, revision: 0 },
      /packageCode/,
    ],
    [
      'blank layerCode',
      { packageCode: 'PKG-1', layerCode: ' ', serial: 1, revision: 0 },
      /layerCode/,
    ],
    ['serial 0', { packageCode: 'PKG-1', layerCode: 'GSB', serial: 0, revision: 0 }, /serial/],
    [
      'text serial',
      { packageCode: 'PKG-1', layerCode: 'GSB', serial: '42', revision: 0 },
      /serial/,
    ],
    [
      'negative revision',
      { packageCode: 'PKG-1', layerCode: 'GSB', serial: 1, revision: -1 },
      /revision/,
    ],
    [
      'fractional revision',
      { packageCode: 'PKG-1', layerCode: 'GSB', serial: 1, revision: 1.5 },
      /revision/,
    ],
  ])('rejects %s', (_label, parts, message) => {
    const err = errorOf(() => formatRfiNumber(parts));
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(ERROR_CODES.VALIDATION);
    expect(err.message).toMatch(message);
  });
});

describe('nextRevisionNumbers', () => {
  it.each([
    [0, 1, [1]],
    [0, 2, [1, 2]],
    [2, 1, [3]],
    [4, 2, [5, 6]],
  ])('after max %i, %i new revision(s) get %j', (max, count, expected) => {
    expect(nextRevisionNumbers(max, count)).toEqual(expected);
  });

  it('returns a frozen list', () => {
    expect(Object.isFrozen(nextRevisionNumbers(0, 2))).toBe(true);
  });

  it.each([
    [-1, 1],
    [1.5, 1],
    [0, 0],
    [0, 3.5],
    ['1', 1],
  ])('rejects max %j / count %j', (max, count) => {
    expect(errorOf(() => nextRevisionNumbers(max, count)).code).toBe('VALIDATION');
  });
});

// ===========================================================================
// Partial approval split (BR-32, §8)
// ===========================================================================
describe('splitLeftovers: prefix, suffix and middle approvals', () => {
  it.each([
    ['prefix', r(1000, 5000), r(1000, 2500), [r(2500, 5000)]],
    ['suffix', r(1000, 5000), r(3500, 5000), [r(1000, 3500)]],
    ['middle', r(1000, 5000), r(2000, 3500), [r(1000, 2000), r(3500, 5000)]],
    ['panel example (§8)', r(10000, 10500), r(10000, 10300), [r(10300, 10500)]],
    [
      'middle example of the §8 tree',
      r(10000, 10500),
      r(10200, 10300),
      [r(10000, 10200), r(10300, 10500)],
    ],
  ])('%s', (_label, rfiRange, approved, leftovers) => {
    expect(splitLeftovers(rfiRange, approved)).toEqual(leftovers);
  });

  it('produces one-metre leftovers at either boundary', () => {
    expect(splitLeftovers(r(0, 10), r(1, 10))).toEqual([r(0, 1)]);
    expect(splitLeftovers(r(0, 10), r(0, 9))).toEqual([r(9, 10)]);
    expect(splitLeftovers(r(0, 10), r(1, 9))).toEqual([r(0, 1), r(9, 10)]);
  });

  it('accepts a one-metre approved part', () => {
    expect(splitLeftovers(r(0, 10), r(5, 6))).toEqual([r(0, 5), r(6, 10)]);
  });

  it('returns frozen ranges and leaves the inputs untouched', () => {
    const rfiRange = deepFreeze(r(1000, 5000));
    const approved = deepFreeze(r(2000, 3500));
    const leftovers = splitLeftovers(rfiRange, approved);
    expect(Object.isFrozen(leftovers)).toBe(true);
    expect(leftovers.every(Object.isFrozen)).toBe(true);
    expect(rfiRange).toEqual(r(1000, 5000));
    expect(approved).toEqual(r(2000, 3500));
  });
});

describe('validatePartialApproval: refused approvals', () => {
  it('a full-range approval is not a partial approval', () => {
    const err = errorOf(() => validatePartialApproval(r(1000, 5000), r(1000, 5000)));
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(ERROR_CODES.VALIDATION);
    expect(err.message).toBe(
      'Approving the whole range 1+000 to 5+000 is a full approval, not a partial one',
    );
    expect(err.details).toEqual({ rfiRange: r(1000, 5000), approvedRange: r(1000, 5000) });
  });

  it.each([
    ['starting before the RFI', r(900, 2000)],
    ['ending after the RFI', r(4000, 5001)],
    ['covering more than the RFI', r(900, 5100)],
    ['disjoint from the RFI', r(6000, 7000)],
    ['touching the RFI end', r(5000, 5100)],
  ])('an approved part %s is refused', (_label, approved) => {
    const err = errorOf(() => validatePartialApproval(r(1000, 5000), approved));
    expect(err.code).toBe(ERROR_CODES.VALIDATION);
    expect(err.message).toMatch(/must lie within the RFI range 1\+000 to 5\+000$/);
  });

  it.each([
    ['empty', r(2000, 2000)],
    ['reversed', r(3000, 2000)],
    ['fractional', r(2000.5, 3000)],
    ['negative', r(-1, 3000)],
    ['missing', undefined],
  ])('an %s approved range is INVALID_RANGE', (_label, approved) => {
    const err = errorOf(() => validatePartialApproval(r(1000, 5000), approved));
    expect(err.code).toBe(ERROR_CODES.INVALID_RANGE);
    expect(err.message).toBe('The approved range is not a valid range');
  });

  it('an invalid RFI range is INVALID_RANGE', () => {
    expect(errorOf(() => validatePartialApproval(r(5, 5), r(1, 2))).code).toBe('INVALID_RANGE');
  });

  it('splitLeftovers refuses the same inputs', () => {
    expect(errorOf(() => splitLeftovers(r(0, 10), r(0, 10))).code).toBe('VALIDATION');
    expect(errorOf(() => splitLeftovers(r(0, 10), r(5, 5))).code).toBe('INVALID_RANGE');
  });
});

// ===========================================================================
// Planning new revision rows (BR-21, BR-22)
// ===========================================================================
describe('planRevisionChildren: the §8 revision tree, step by step', () => {
  // R0 [10000,10500) PARTLY_APPROVED (approved [10200,10300))
  // ├── R1 [10000,10200) PARTIAL_LEFTOVER -> REJECTED
  // │     └── R3 [10000,10200) REJECTION_REVISION
  // ├── R2 [10300,10500) PARTIAL_LEFTOVER
  // │     └── R5 [10350,10450) REVOCATION_REWORK
  // └── R4 [10200,10300) REVOCATION_REWORK
  const R0 = rfi();
  const asRfi = (child, id) => ({ ...child, id, version: 1 });

  const [c1, c2] = planRevisionChildren({
    parent: R0,
    origin: 'PARTIAL_LEFTOVER',
    approvedRange: r(10200, 10300),
    maxRevisionInTree: 0,
  });
  const R1 = asRfi(c1, 'R1');
  const R2 = asRfi(c2, 'R2');
  const [c3] = planRevisionChildren({
    parent: { ...R1, status: 'REJECTED' },
    origin: 'REJECTION_REVISION',
    maxRevisionInTree: 2,
  });
  const [c4] = planRevisionChildren({
    parent: R0,
    origin: 'REVOCATION_REWORK',
    range: r(10200, 10300),
    originRevocationId: 'V-R0',
    maxRevisionInTree: 3,
  });
  const [c5] = planRevisionChildren({
    parent: R2,
    origin: 'REVOCATION_REWORK',
    range: r(10350, 10450),
    originRevocationId: 'V-R2',
    maxRevisionInTree: 4,
  });

  it.each([
    ['R1', c1, 1, 'R0', r(10000, 10200), 'PARTIAL_LEFTOVER'],
    ['R2', c2, 2, 'R0', r(10300, 10500), 'PARTIAL_LEFTOVER'],
    ['R3', c3, 3, 'R1', r(10000, 10200), 'REJECTION_REVISION'],
    ['R4', c4, 4, 'R0', r(10200, 10300), 'REVOCATION_REWORK'],
    ['R5', c5, 5, 'R2', r(10350, 10450), 'REVOCATION_REWORK'],
  ])('%s', (_name, child, revision, parentId, range, origin) => {
    expect(child).toMatchObject({
      revision,
      parentId,
      rootId: 'R0',
      range,
      origin,
      status: 'DRAFT',
    });
  });

  it('the middle split gives consecutive numbers in chainage order', () => {
    expect([c1.revision, c2.revision]).toEqual([1, 2]);
    expect(c1.range.start).toBeLessThan(c2.range.start);
  });

  it('every revision keeps the serial, package, layer and company of the tree', () => {
    for (const child of [c1, c2, c3, c4, c5]) {
      expect(child).toMatchObject({ serial: 3, packageId: 1, layerId: 4, companyId: 10 });
    }
  });

  it('only rework revisions carry their revocation', () => {
    expect([c1, c2, c3].map((c) => c.originRevocationId)).toEqual([null, null, null]);
    expect([c4.originRevocationId, c5.originRevocationId]).toEqual(['V-R0', 'V-R2']);
  });

  it('formats as PKG-1/WMM/0003/R1 ... R5', () => {
    const numbers = [c1, c2, c3, c4, c5].map((c) =>
      formatRfiNumber({
        packageCode: 'PKG-1',
        layerCode: 'WMM',
        serial: c.serial,
        revision: c.revision,
      }),
    );
    expect(numbers).toEqual([
      'PKG-1/WMM/0003/R1',
      'PKG-1/WMM/0003/R2',
      'PKG-1/WMM/0003/R3',
      'PKG-1/WMM/0003/R4',
      'PKG-1/WMM/0003/R5',
    ]);
  });

  it('children of one parent are disjoint (R1, R2, R4 under R0)', () => {
    const siblings = [c1, c2, c4].map((c) => c.range);
    expect(totalLength(siblings)).toBe(siblings.reduce((s, x) => s + x.end - x.start, 0));
  });
});

describe('planRevisionChildren: shapes and errors', () => {
  it('a prefix approval creates exactly one leftover revision', () => {
    const children = planRevisionChildren({
      parent: rfi(),
      origin: 'PARTIAL_LEFTOVER',
      approvedRange: r(10000, 10300),
      maxRevisionInTree: 0,
    });
    expect(children).toHaveLength(1);
    expect(children[0]).toEqual({
      packageId: 1,
      layerId: 4,
      companyId: 10,
      serial: 3,
      revision: 1,
      parentId: 'R0',
      rootId: 'R0',
      origin: 'PARTIAL_LEFTOVER',
      originRevocationId: null,
      status: 'DRAFT',
      range: r(10300, 10500),
    });
  });

  it('numbers from the highest revision in the tree, not the parent', () => {
    const [child] = planRevisionChildren({
      parent: rfi({ id: 'R1', revision: 1, parentId: 'R0' }),
      origin: 'REJECTION_REVISION',
      maxRevisionInTree: 7,
    });
    expect(child.revision).toBe(8);
  });

  it('returns frozen children and does not mutate the parent', () => {
    const parent = deepFreeze(rfi());
    const children = planRevisionChildren({
      parent,
      origin: 'PARTIAL_LEFTOVER',
      approvedRange: deepFreeze(r(10100, 10200)),
      maxRevisionInTree: 0,
    });
    expect(Object.isFrozen(children)).toBe(true);
    expect(children.every((c) => Object.isFrozen(c) && Object.isFrozen(c.range))).toBe(true);
    expect(parent).toEqual(rfi());
  });

  it('is deterministic', () => {
    const input = {
      parent: rfi(),
      origin: 'PARTIAL_LEFTOVER',
      approvedRange: r(10100, 10200),
      maxRevisionInTree: 0,
    };
    expect(planRevisionChildren(input)).toEqual(planRevisionChildren(input));
  });

  it.each([
    ['no input', undefined, 'VALIDATION', /input object/],
    [
      'no parent',
      { origin: 'REJECTION_REVISION', maxRevisionInTree: 0 },
      'VALIDATION',
      /parent RFI is required/,
    ],
    [
      'parent without id',
      { parent: rfi({ id: '' }), origin: 'REJECTION_REVISION', maxRevisionInTree: 0 },
      'VALIDATION',
      /text id/,
    ],
    [
      'parent without serial',
      { parent: rfi({ serial: 0 }), origin: 'REJECTION_REVISION', maxRevisionInTree: 0 },
      'VALIDATION',
      /serial/,
    ],
    [
      'parent with invalid range',
      { parent: rfi({ range: r(5, 5) }), origin: 'REJECTION_REVISION', maxRevisionInTree: 0 },
      'VALIDATION',
      /invalid range/,
    ],
    [
      'max below the parent revision',
      { parent: rfi({ revision: 3 }), origin: 'REJECTION_REVISION', maxRevisionInTree: 2 },
      'VALIDATION',
      /at least the parent revision/,
    ],
    [
      'origin NEW',
      { parent: rfi(), origin: 'NEW', maxRevisionInTree: 0 },
      'VALIDATION',
      /cannot have origin "NEW"/,
    ],
    [
      'unknown origin',
      { parent: rfi(), origin: 'COPY', maxRevisionInTree: 0 },
      'VALIDATION',
      /cannot have origin "COPY"/,
    ],
    [
      'partial without approvedRange',
      { parent: rfi(), origin: 'PARTIAL_LEFTOVER', maxRevisionInTree: 0 },
      'INVALID_RANGE',
      /approved range/,
    ],
    [
      'partial of the whole range',
      {
        parent: rfi(),
        origin: 'PARTIAL_LEFTOVER',
        approvedRange: r(10000, 10500),
        maxRevisionInTree: 0,
      },
      'VALIDATION',
      /full approval/,
    ],
    [
      'rework without revocation id',
      { parent: rfi(), origin: 'REVOCATION_REWORK', range: r(10000, 10100), maxRevisionInTree: 0 },
      'VALIDATION',
      /originRevocationId/,
    ],
    [
      'rework with invalid range',
      {
        parent: rfi(),
        origin: 'REVOCATION_REWORK',
        range: r(1, 1),
        originRevocationId: 'V',
        maxRevisionInTree: 0,
      },
      'INVALID_RANGE',
      /revoked range/,
    ],
    [
      'rework outside the parent',
      {
        parent: rfi(),
        origin: 'REVOCATION_REWORK',
        range: r(10400, 10600),
        originRevocationId: 'V',
        maxRevisionInTree: 0,
      },
      'VALIDATION',
      /must lie within/,
    ],
  ])('%s', (_label, input, code, message) => {
    const err = errorOf(() => planRevisionChildren(input));
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(code);
    expect(err.message).toMatch(message);
  });
});

// ===========================================================================
// Property-based tests
// ===========================================================================
// An RFI range and a PROPER sub-range of it (never the whole range).
const splitArb = fc
  .record({ start: fc.integer({ min: 0, max: 5000 }), length: fc.integer({ min: 2, max: 400 }) })
  .chain(({ start, length }) =>
    fc
      .tuple(fc.integer({ min: 0, max: length - 1 }), fc.integer({ min: 1, max: length }))
      .filter(([a, b]) => a < b && !(a === 0 && b === length))
      .map(([a, b]) => ({ rfiRange: r(start, start + length), approved: r(start + a, start + b) })),
  );

const RUNS = { numRuns: 1000 };

describe('partial-approval split (properties)', () => {
  it('leftovers rebuild the RFI with the approved part, without gaps, overlaps or empty pieces', () => {
    fc.assert(
      fc.property(splitArb, ({ rfiRange, approved }) => {
        const leftovers = splitLeftovers(rfiRange, approved);
        // conservation of length
        const leftoverLength = leftovers.reduce((s, x) => s + (x.end - x.start), 0);
        expect(rfiRange.end - rfiRange.start).toBe(approved.end - approved.start + leftoverLength);
        // exact reconstruction
        expect(union(leftovers, [approved])).toEqual([rfiRange]);
        for (const [i, x] of leftovers.entries()) {
          expect(x.end - x.start).toBeGreaterThan(0); // never empty
          expect(x.start >= rfiRange.start && x.end <= rfiRange.end).toBe(true); // contained
          expect(x.end <= approved.start || x.start >= approved.end).toBe(true); // outside approved
          if (i > 0) expect(leftovers[i - 1].end).toBeLessThanOrEqual(x.start); // ascending, disjoint
        }
      }),
      RUNS,
    );
  });

  it('prefix or suffix -> 1 leftover; middle -> 2', () => {
    fc.assert(
      fc.property(splitArb, ({ rfiRange, approved }) => {
        const expected =
          (approved.start > rfiRange.start ? 1 : 0) + (approved.end < rfiRange.end ? 1 : 0);
        expect(splitLeftovers(rfiRange, approved)).toHaveLength(expected);
      }),
      RUNS,
    );
  });

  it('accepts exactly the proper sub-ranges (model check over arbitrary pairs)', () => {
    const anyRange = fc
      .tuple(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 1, max: 30 }))
      .map(([s, l]) => r(s, s + l));
    fc.assert(
      fc.property(anyRange, anyRange, (rfiRange, approved) => {
        const proper =
          approved.start >= rfiRange.start &&
          approved.end <= rfiRange.end &&
          !(approved.start === rfiRange.start && approved.end === rfiRange.end);
        let accepted = true;
        try {
          validatePartialApproval(rfiRange, approved);
        } catch (err) {
          expect(err.code).toBe('VALIDATION');
          accepted = false;
        }
        expect(accepted).toBe(proper);
      }),
      RUNS,
    );
  });

  it('planned leftover revisions are numbered max+1, max+2 in chainage order', () => {
    fc.assert(
      fc.property(splitArb, fc.integer({ min: 0, max: 50 }), ({ rfiRange, approved }, max) => {
        const children = planRevisionChildren({
          parent: rfi({ range: rfiRange }),
          origin: 'PARTIAL_LEFTOVER',
          approvedRange: approved,
          maxRevisionInTree: max,
        });
        expect(children.map((c) => c.revision)).toEqual(children.map((_, i) => max + 1 + i));
        expect(children.map((c) => c.range)).toEqual(splitLeftovers(rfiRange, approved));
      }),
      RUNS,
    );
  });
});

describe('planRevisionChildren: parent identity fields', () => {
  it.each([
    ['without a rootId', { rootId: '' }, /text rootId/],
    ['with a negative revision', { revision: -1 }, /revision as a whole number/],
    ['with a fractional revision', { revision: 0.5 }, /revision as a whole number/],
  ])('refuses a parent %s', (_label, over, message) => {
    const err = errorOf(() =>
      planRevisionChildren({
        parent: rfi(over),
        origin: 'REJECTION_REVISION',
        maxRevisionInTree: 3,
      }),
    );
    expect(err.code).toBe('VALIDATION');
    expect(err.message).toMatch(message);
  });
});

describe('domain entry point', () => {
  it('re-exports the revision functions', () => {
    expect(domain.formatRfiNumber).toBe(formatRfiNumber);
    expect(domain.nextRevisionNumbers).toBe(nextRevisionNumbers);
    expect(domain.validatePartialApproval).toBe(validatePartialApproval);
    expect(domain.splitLeftovers).toBe(splitLeftovers);
    expect(domain.planRevisionChildren).toBe(planRevisionChildren);
  });
});
