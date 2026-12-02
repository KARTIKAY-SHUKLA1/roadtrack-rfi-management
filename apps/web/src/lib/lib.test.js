import { describe, expect, it } from 'vitest';
import { toQueryString } from './query.js';
import { formatDateTime, isoToIstLocal, istLocalToIso } from './format.js';

describe('toQueryString', () => {
  it('encodes values (a chainage "+" becomes %2B) and skips empty ones', () => {
    expect(toQueryString({ packageId: 1, layerId: '', from: '10+000', to: '10+500' })).toBe(
      '?packageId=1&from=10%2B000&to=10%2B500',
    );
    expect(toQueryString({ status: undefined })).toBe('');
  });
});

describe('IST helpers', () => {
  it('turns a datetime-local value into ISO 8601 with +05:30', () => {
    expect(istLocalToIso('2026-12-03T10:30')).toBe('2026-12-03T10:30:00+05:30');
    expect(istLocalToIso('2026-12-03')).toBeNull();
  });

  it('shows instants in IST whatever the browser time zone', () => {
    expect(formatDateTime('2026-12-02T08:32:11Z')).toBe('02 Dec 2026, 14:02 IST');
    expect(isoToIstLocal('2026-12-02T08:32:11Z')).toBe('2026-12-02T14:02');
  });
});
