import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@roadtrack/shared';
import { DomainError, violation } from '../../../src/domain/errors.js';
import { AppError } from '../../../src/lib/errors.js';
import * as domain from '../../../src/domain/index.js';

describe('DomainError', () => {
  it('carries a shared error code, a message and optional details', () => {
    const err = new DomainError(ERROR_CODES.INVALID_TRANSITION, 'Cannot approve a DRAFT', {
      from: 'DRAFT',
    });
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('DomainError');
    expect(err.code).toBe('INVALID_TRANSITION');
    expect(err.message).toBe('Cannot approve a DRAFT');
    expect(err.details).toEqual({ from: 'DRAFT' });
  });

  it('omits details when none are given', () => {
    const err = new DomainError(ERROR_CODES.STALE_RFI, 'Already approved');
    expect('details' in err).toBe(false);
  });

  it('is independent of HTTP: no status, and not an AppError', () => {
    const err = new DomainError(ERROR_CODES.OVERLAP, 'Overlaps PKG-1/WMM/0003');
    expect(err.status).toBeUndefined();
    expect(err).not.toBeInstanceOf(AppError);
  });

  it.each(Object.values(ERROR_CODES))('accepts shared code %s', (code) => {
    expect(new DomainError(code, 'message').code).toBe(code);
  });

  it.each([
    ['unknown code', 'NOT_A_CODE'],
    ['lower-case variant', 'overlap'],
    ['undefined', undefined],
    ['number', 409],
  ])('rejects an %s as a programming error', (_label, code) => {
    expect(() => new DomainError(code, 'message')).toThrow(TypeError);
  });

  it.each([
    ['empty', ''],
    ['whitespace', '   '],
    ['missing', undefined],
    ['non-text', 42],
  ])('requires a message (%s rejected)', (_label, message) => {
    expect(() => new DomainError(ERROR_CODES.OVERLAP, message)).toThrow(TypeError);
  });
});

describe('violation', () => {
  it('builds a frozen rule violation', () => {
    const v = violation(ERROR_CODES.LAYER_NOT_CERTIFIED, 'GSB not approved on 10+500 to 10+700', {
      missing: [{ start: 10500, end: 10700 }],
    });
    expect(v).toEqual({
      code: 'LAYER_NOT_CERTIFIED',
      message: 'GSB not approved on 10+500 to 10+700',
      details: { missing: [{ start: 10500, end: 10700 }] },
    });
    expect(Object.isFrozen(v)).toBe(true);
    expect(v).not.toBeInstanceOf(Error);
  });

  it('omits details when none are given', () => {
    expect(violation(ERROR_CODES.REASON_REQUIRED, 'A reason is required')).toEqual({
      code: 'REASON_REQUIRED',
      message: 'A reason is required',
    });
  });

  it('rejects unknown codes and empty messages', () => {
    expect(() => violation('MADE_UP', 'x')).toThrow(TypeError);
    expect(() => violation(ERROR_CODES.OVERLAP, '')).toThrow(TypeError);
  });
});

describe('domain entry point', () => {
  it('re-exports errors', () => {
    expect(domain.DomainError).toBe(DomainError);
    expect(domain.violation).toBe(violation);
  });
});
