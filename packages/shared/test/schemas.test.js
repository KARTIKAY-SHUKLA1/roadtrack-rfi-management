import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  chainageRangeInput,
  chainageString,
  rangeSchema,
  rfiStatusSchema,
  roleSchema,
} from '../src/schemas.js';
import { MAX_CHAINAGE_M, formatChainage, parseChainage } from '../src/chainage.js';
import { isRange } from '../src/intervals.js';
import { RFI_STATUS, ROLES } from '../src/enums.js';
import * as shared from '../src/index.js';

const issuesOf = (result) => result.error.issues.map((i) => ({ path: i.path, message: i.message }));

describe('chainageString', () => {
  it.each([
    ['0+000', 0],
    ['10+500', 10500],
    ['20+000', 20000],
    ['999+999', MAX_CHAINAGE_M],
    ['  12+300 ', 12300],
  ])('parses %j to %i metres', (text, metres) => {
    expect(chainageString.parse(text)).toBe(metres);
  });

  it.each(['', '10+50', '010+500', '10.5+000', '-1+000', 'abc'])('rejects %j', (text) => {
    expect(chainageString.safeParse(text).success).toBe(false);
  });

  it('reports the parser message, so forms show the same text as the API', () => {
    const [issue] = issuesOf(chainageString.safeParse('10+50'));
    expect(issue.message).toMatch(/exactly three metre digits, e\.g\. 10\+500/);
  });

  it.each([10500, null, undefined, {}])('rejects non-text %j', (value) => {
    const result = chainageString.safeParse(value);
    expect(result.success).toBe(false);
    expect(issuesOf(result)[0].message).toBe('Chainage must be text in km+mmm form');
  });
});

describe('rangeSchema', () => {
  it('accepts a valid range and returns a frozen domain range', () => {
    const range = rangeSchema.parse({ start: 10000, end: 10300 });
    expect(range).toEqual({ start: 10000, end: 10300 });
    expect(Object.isFrozen(range)).toBe(true);
  });

  it.each([
    [0, 1],
    [0, 20000],
    [MAX_CHAINAGE_M - 1, MAX_CHAINAGE_M],
  ])('accepts boundary range [%i, %i)', (start, end) => {
    expect(rangeSchema.parse({ start, end })).toEqual({ start, end });
  });

  it.each([
    ['empty range', { start: 100, end: 100 }, ['end']],
    ['reversed range', { start: 200, end: 100 }, ['end']],
    ['negative start', { start: -1, end: 10 }, ['start']],
    ['end above 999+999', { start: 0, end: MAX_CHAINAGE_M + 1 }, ['end']],
    ['fractional start', { start: 0.5, end: 10 }, ['start']],
    ['numeric strings', { start: '0', end: '10' }, ['start']],
    ['NaN', { start: Number.NaN, end: 10 }, ['start']],
    ['Infinity', { start: 0, end: Number.POSITIVE_INFINITY }, ['end']],
    ['missing end', { start: 0 }, ['end']],
  ])('rejects %s and points at the field', (_label, input, path) => {
    const result = rangeSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(issuesOf(result)[0].path).toEqual(path);
  });

  it('explains a reversed range in words', () => {
    const [issue] = issuesOf(rangeSchema.safeParse({ start: 200, end: 100 }));
    expect(issue.message).toBe('end must be after start (minimum length 1 m)');
  });

  it('rejects unknown keys (no mass assignment)', () => {
    const result = rangeSchema.safeParse({ start: 0, end: 10, status: 'APPROVED' });
    expect(result.success).toBe(false);
    expect(result.error.issues[0].code).toBe('unrecognized_keys');
  });

  it.each([null, undefined, [0, 10], '0-10', 10])('rejects non-object %j', (value) => {
    expect(rangeSchema.safeParse(value).success).toBe(false);
  });

  it('agrees with makeRange/isRange on every input (property)', () => {
    const bound = fc.oneof(
      fc.integer({ min: -5, max: MAX_CHAINAGE_M + 5 }),
      fc.integer({ min: 0, max: 50 }),
      fc.double({ noNaN: false }),
      fc.constantFrom(0, 1, MAX_CHAINAGE_M, MAX_CHAINAGE_M + 1, -0),
    );
    fc.assert(
      fc.property(bound, bound, (start, end) => {
        const input = { start, end };
        return rangeSchema.safeParse(input).success === isRange(input);
      }),
      { numRuns: 2000 },
    );
  });
});

describe('chainageRangeInput', () => {
  it('converts chainage text to a frozen range', () => {
    const range = chainageRangeInput.parse({ from: '10+000', to: '10+500' });
    expect(range).toEqual({ start: 10000, end: 10500 });
    expect(Object.isFrozen(range)).toBe(true);
  });

  it('accepts a one-metre range and the full package', () => {
    expect(chainageRangeInput.parse({ from: '0+000', to: '0+001' })).toEqual({ start: 0, end: 1 });
    expect(chainageRangeInput.parse({ from: '0+000', to: '20+000' })).toEqual({
      start: 0,
      end: 20000,
    });
  });

  it.each([
    ['equal ends', { from: '10+500', to: '10+500' }, ['to']],
    ['reversed', { from: '10+700', to: '10+500' }, ['to']],
    ['bad "from" text', { from: '10+50', to: '10+500' }, ['from']],
    ['bad "to" text', { from: '10+000', to: 'later' }, ['to']],
    ['numbers instead of text', { from: 10000, to: 10500 }, ['from']],
    ['missing "to"', { from: '10+000' }, ['to']],
  ])('rejects %s and points at the field', (_label, input, path) => {
    const result = chainageRangeInput.safeParse(input);
    expect(result.success).toBe(false);
    expect(issuesOf(result)[0].path).toEqual(path);
  });

  it('rejects unknown keys', () => {
    expect(chainageRangeInput.safeParse({ from: '0+000', to: '0+100', layer: 'GSB' }).success).toBe(
      false,
    );
  });

  it('gives the same range as parsing each end and using rangeSchema (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: MAX_CHAINAGE_M }),
        fc.integer({ min: 0, max: MAX_CHAINAGE_M }),
        (a, b) => {
          const viaText = chainageRangeInput.safeParse({
            from: formatChainage(a),
            to: formatChainage(b),
          });
          const viaNumbers = rangeSchema.safeParse({
            start: parseChainage(formatChainage(a)),
            end: parseChainage(formatChainage(b)),
          });
          expect(viaText.success).toBe(viaNumbers.success);
          if (viaText.success) expect(viaText.data).toEqual(viaNumbers.data);
        },
      ),
      { numRuns: 1000 },
    );
  });
});

describe('enum schemas', () => {
  it.each(Object.values(ROLES))('roleSchema accepts %s', (role) => {
    expect(roleSchema.parse(role)).toBe(role);
  });

  it.each(Object.values(RFI_STATUS))('rfiStatusSchema accepts %s', (status) => {
    expect(rfiStatusSchema.parse(status)).toBe(status);
  });

  it.each(['contractor', 'SUPERUSER', '', null, 1])('roleSchema rejects %j', (value) => {
    const result = roleSchema.safeParse(value);
    expect(result.success).toBe(false);
    expect(issuesOf(result)[0].message).toMatch(/^Role must be one of: CONTRACTOR, ENGINEER/);
  });

  it.each(['approved', 'CLOSED', 'AT_RISK', '', undefined])(
    'rfiStatusSchema rejects %j',
    (value) => {
      expect(rfiStatusSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe('package entry point', () => {
  it('re-exports every schema from @roadtrack/shared', () => {
    expect(shared.chainageString).toBe(chainageString);
    expect(shared.rangeSchema).toBe(rangeSchema);
    expect(shared.chainageRangeInput).toBe(chainageRangeInput);
    expect(shared.roleSchema).toBe(roleSchema);
    expect(shared.rfiStatusSchema).toBe(rfiStatusSchema);
  });
});
