import { describe, expect, it } from 'vitest';
import {
  ChainageError,
  MAX_CHAINAGE_M,
  PACKAGE_LENGTH_M,
  formatChainage,
  formatRange,
  parseChainage,
} from '../src/chainage.js';
import * as shared from '../src/index.js';

describe('constants', () => {
  it('defines a 20 km package', () => {
    expect(PACKAGE_LENGTH_M).toBe(20000);
  });

  it('caps chainage at 999+999', () => {
    expect(MAX_CHAINAGE_M).toBe(999999);
  });
});

describe('parseChainage: valid input', () => {
  it.each([
    ['0+000', 0],
    ['0+001', 1],
    ['0+999', 999],
    ['1+000', 1000],
    ['9+999', 9999],
    ['10+000', 10000],
    ['10+500', 10500],
    ['10+700', 10700],
    ['12+300', 12300],
    ['20+000', PACKAGE_LENGTH_M],
    ['100+000', 100000],
    ['999+999', MAX_CHAINAGE_M],
  ])('%s -> %i m', (text, metres) => {
    expect(parseChainage(text)).toBe(metres);
  });

  it.each([' 10+500', '10+500 ', '\t10+500\n', '  0+000  '])(
    'ignores surrounding whitespace in %j',
    (text) => {
      expect(parseChainage(text)).toBe(text.trim() === '0+000' ? 0 : 10500);
    },
  );

  it('accepts chainages beyond the package length (bounds are checked by business rules)', () => {
    expect(parseChainage('20+001')).toBe(20001);
  });
});

describe('parseChainage: invalid input', () => {
  it.each([
    ['empty string', ''],
    ['only whitespace', '   '],
    ['missing plus', '10500'],
    ['too few metre digits', '10+50'],
    ['one metre digit', '10+5'],
    ['too many metre digits', '10+5000'],
    ['missing kilometres', '+500'],
    ['missing metres', '10+'],
    ['leading zero in kilometres', '010+500'],
    ['double zero kilometres', '00+500'],
    ['four kilometre digits', '1000+000'],
    ['negative sign', '-1+000'],
    ['explicit plus sign', '+10+500'],
    ['decimal kilometres', '10.5+000'],
    ['decimal metres', '10+5.00'],
    ['inner space before plus', '10 +500'],
    ['inner space after plus', '10+ 500'],
    ['wrong separator', '10-500'],
    ['two separators', '10+500+000'],
    ['letters', 'abc'],
    ['trailing letter', '10+500m'],
    ['full-width digits', '１０+５００'],
    ['full-width plus', '10＋500'],
  ])('rejects %s (%j)', (_label, text) => {
    expect(() => parseChainage(text)).toThrow(ChainageError);
  });

  it.each([
    ['number', 10500],
    ['null', null],
    ['undefined', undefined],
    ['object', { km: 10, m: 500 }],
    ['array', ['10+500']],
  ])('rejects a non-string %s', (_label, value) => {
    expect(() => parseChainage(value)).toThrow(ChainageError);
  });

  it('explains the expected format in the error', () => {
    expect(() => parseChainage('10+50')).toThrow(/km\+mmm.*e\.g\. 10\+500/);
  });

  it('marks errors with a stable code', () => {
    try {
      parseChainage('nope');
      expect.unreachable();
    } catch (err) {
      expect(err.code).toBe('INVALID_CHAINAGE');
      expect(err.name).toBe('ChainageError');
      expect(err).toBeInstanceOf(Error);
    }
  });
});

describe('formatChainage', () => {
  it.each([
    [0, '0+000'],
    [1, '0+001'],
    [10, '0+010'],
    [100, '0+100'],
    [999, '0+999'],
    [1000, '1+000'],
    [10500, '10+500'],
    [12300, '12+300'],
    [20000, '20+000'],
    [MAX_CHAINAGE_M, '999+999'],
  ])('%i m -> %s', (metres, text) => {
    expect(formatChainage(metres)).toBe(text);
  });

  it('formats negative zero as 0+000', () => {
    expect(formatChainage(-0)).toBe('0+000');
  });

  it.each([
    ['negative', -1],
    ['fraction', 10.5],
    ['above 999+999', MAX_CHAINAGE_M + 1],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
    ['numeric string', '10500'],
    ['null', null],
    ['undefined', undefined],
    ['bigint', 10500n],
  ])('rejects %s', (_label, value) => {
    expect(() => formatChainage(value)).toThrow(ChainageError);
  });
});

describe('round trip', () => {
  it('parse(format(m)) === m for every metre of a package and beyond (0 to 20 100)', () => {
    for (let m = 0; m <= PACKAGE_LENGTH_M + 100; m += 1) {
      expect(parseChainage(formatChainage(m))).toBe(m);
    }
  });

  it('format(parse(s)) === s for canonical text', () => {
    for (const s of ['0+000', '0+007', '3+040', '10+500', '19+999', '20+000', '999+999']) {
      expect(formatChainage(parseChainage(s))).toBe(s);
    }
  });

  it('round trips at the top of the format', () => {
    for (let m = MAX_CHAINAGE_M - 1000; m <= MAX_CHAINAGE_M; m += 1) {
      expect(parseChainage(formatChainage(m))).toBe(m);
    }
  });

  it('normalises surrounding whitespace on the way back', () => {
    expect(formatChainage(parseChainage('  12+300 '))).toBe('12+300');
  });
});

describe('formatRange', () => {
  it('uses the wording of the panel scenario message', () => {
    expect(formatRange({ start: 10500, end: 10700 })).toBe('10+500 to 10+700');
  });

  it.each([
    [{ start: 0, end: 1 }, '0+000 to 0+001'],
    [{ start: 0, end: PACKAGE_LENGTH_M }, '0+000 to 20+000'],
    [{ start: 10000, end: 10300 }, '10+000 to 10+300'],
    [{ start: 999, end: 1000 }, '0+999 to 1+000'],
  ])('formats %j as %s', (range, text) => {
    expect(formatRange(range)).toBe(text);
  });

  it.each([
    ['empty range (start = end)', { start: 100, end: 100 }],
    ['reversed range', { start: 200, end: 100 }],
    ['fractional bound', { start: 0.5, end: 100 }],
    ['negative bound', { start: -1, end: 100 }],
    ['missing end', { start: 100 }],
    ['null', null],
    ['undefined', undefined],
    ['string', '10+500 to 10+700'],
  ])('rejects %s', (_label, value) => {
    expect(() => formatRange(value)).toThrow(ChainageError);
  });
});

describe('package entry point', () => {
  it('re-exports the chainage API from @roadtrack/shared', () => {
    expect(shared.parseChainage).toBe(parseChainage);
    expect(shared.formatChainage).toBe(formatChainage);
    expect(shared.formatRange).toBe(formatRange);
    expect(shared.ChainageError).toBe(ChainageError);
    expect(shared.PACKAGE_LENGTH_M).toBe(20000);
    expect(shared.MAX_CHAINAGE_M).toBe(999999);
  });
});
