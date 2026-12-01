// HTTP status table (src/lib/httpStatus.js, ARCHITECTURE §16, DEC-15).
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@roadtrack/shared';
import { HTTP_STATUS, statusFor } from '../../../src/lib/httpStatus.js';

describe('HTTP_STATUS', () => {
  it.each(Object.values(ERROR_CODES))('%s has an explicit status', (code) => {
    expect(Object.hasOwn(HTTP_STATUS, code)).toBe(true);
    expect(Number.isInteger(HTTP_STATUS[code])).toBe(true);
    expect(HTTP_STATUS[code]).toBeGreaterThanOrEqual(400);
    expect(HTTP_STATUS[code]).toBeLessThan(600);
  });

  it('has no entries for codes that do not exist', () => {
    const known = new Set(Object.values(ERROR_CODES));
    expect(Object.keys(HTTP_STATUS).filter((code) => !known.has(code))).toEqual([]);
  });

  it('only INTERNAL and BUSY_RETRY are server errors', () => {
    const serverSide = Object.entries(HTTP_STATUS)
      .filter(([, status]) => status >= 500)
      .map(([code]) => code)
      .sort();
    expect(serverSide).toEqual(['BUSY_RETRY', 'INTERNAL']);
  });

  it.each([
    ['VALIDATION', 400],
    ['INVALID_JSON', 400],
    ['UNAUTHENTICATED', 401],
    ['INVALID_CREDENTIALS', 401],
    ['FORBIDDEN_ROLE', 403],
    ['ORIGIN_NOT_ALLOWED', 403],
    ['CSRF_TOKEN_INVALID', 403],
    ['NOT_FOUND', 404],
    ['FORBIDDEN_SCOPE', 404],
    ['PAYLOAD_TOO_LARGE', 413],
    ['UNSUPPORTED_MEDIA_TYPE', 415],
    ['RATE_LIMITED', 429],
    ['INVALID_TRANSITION', 409],
    ['STALE_RFI', 409],
    ['OVERLAP', 409],
    ['CONFLICT', 409],
    ['LAYER_NOT_CERTIFIED', 422],
    ['AT_RISK', 422],
    ['ALREADY_REVOKED', 422],
    ['CLEAR_GUARD', 422],
    ['INTERNAL', 500],
    ['BUSY_RETRY', 503],
  ])('%s → %i (ARCHITECTURE §16)', (code, status) => {
    expect(statusFor(code)).toBe(status);
  });

  it('is frozen', () => {
    expect(Object.isFrozen(HTTP_STATUS)).toBe(true);
  });
});

describe('statusFor', () => {
  it('unknown codes are 500', () => {
    expect(statusFor('NO_SUCH_CODE')).toBe(500);
    expect(statusFor(undefined)).toBe(500);
  });
});

describe('statusFor with prototype keys', () => {
  it('treats Object.prototype names as unknown codes (500)', () => {
    for (const key of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) {
      expect(statusFor(key)).toBe(500);
    }
  });
});
