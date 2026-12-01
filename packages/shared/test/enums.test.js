import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  FLAG_RESOLUTION,
  LIVE_RFI_STATUSES,
  OPEN_RFI_STATUSES,
  REVOCATION_SOURCE,
  RFI_ACTIONS,
  RFI_ORIGIN,
  RFI_STATUS,
  ROLES,
  STRIP_STATUS,
} from '../src/enums.js';
import { ChainageError } from '../src/chainage.js';
import { IntervalError } from '../src/intervals.js';
import * as shared from '../src/index.js';

const ENUMS = {
  ROLES,
  RFI_STATUS,
  RFI_ACTIONS,
  RFI_ORIGIN,
  FLAG_RESOLUTION,
  REVOCATION_SOURCE,
  STRIP_STATUS,
  ERROR_CODES,
};

describe('enum values match docs/ARCHITECTURE.md exactly', () => {
  it('ROLES (§5)', () => {
    expect(Object.values(ROLES)).toEqual(['CONTRACTOR', 'ENGINEER', 'PROJECT_MANAGER', 'ADMIN']);
  });

  it('RFI_STATUS (§7, REVOKED from Variant B)', () => {
    expect(Object.values(RFI_STATUS)).toEqual([
      'DRAFT',
      'SUBMITTED',
      'SCHEDULED',
      'INSPECTED',
      'APPROVED',
      'REJECTED',
      'PARTLY_APPROVED',
      'REVOKED',
    ]);
  });

  it('RFI_ACTIONS use the §7 state-machine action names', () => {
    expect(Object.values(RFI_ACTIONS)).toEqual([
      'create',
      'edit',
      'submit',
      'schedule',
      'inspect',
      'approve',
      'reject',
      'partApprove',
      'revise',
      'revoke',
    ]);
  });

  it('RFI_ORIGIN (§5)', () => {
    expect(Object.values(RFI_ORIGIN)).toEqual([
      'NEW',
      'REJECTION_REVISION',
      'PARTIAL_LEFTOVER',
      'REVOCATION_REWORK',
    ]);
  });

  it('FLAG_RESOLUTION (§5)', () => {
    expect(Object.values(FLAG_RESOLUTION)).toEqual(['CLEARED', 'REVOKED', 'SUPERSEDED']);
  });

  it('REVOCATION_SOURCE (§5)', () => {
    expect(Object.values(REVOCATION_SOURCE)).toEqual(['LAB_TEST', 'FLAG_RESOLUTION']);
  });

  it('STRIP_STATUS: the four PDF statuses plus AT_RISK and REVOKED (§10, C5)', () => {
    expect(new Set(Object.values(STRIP_STATUS))).toEqual(
      new Set(['REVOKED', 'AT_RISK', 'APPROVED', 'UNDER_INSPECTION', 'REJECTED', 'NOT_STARTED']),
    );
  });

  it('ERROR_CODES include every code named in §16', () => {
    const codes = Object.values(ERROR_CODES);
    for (const code of [
      'VALIDATION',
      'INVALID_TRANSITION',
      'STALE_RFI',
      'OVERLAP',
      'LAYER_NOT_CERTIFIED',
      'AT_RISK',
      'ALREADY_REVOKED',
      'CLEAR_GUARD',
      'BUSY_RETRY',
    ]) {
      expect(codes).toContain(code);
    }
  });

  it('ERROR_CODES include the codes already raised by the shared package and the API', () => {
    expect(ERROR_CODES.INVALID_CHAINAGE).toBe(new ChainageError('x').code);
    expect(ERROR_CODES.INVALID_RANGE).toBe(new IntervalError('x').code);
    for (const code of ['NOT_FOUND', 'INVALID_JSON', 'PAYLOAD_TOO_LARGE', 'INTERNAL']) {
      expect(ERROR_CODES[code]).toBe(code);
    }
  });

  it('ERROR_CODES include the authentication and request-security codes (M3, DEC-15)', () => {
    for (const code of [
      'UNAUTHENTICATED',
      'INVALID_CREDENTIALS',
      'RATE_LIMITED',
      'ORIGIN_NOT_ALLOWED',
      'CSRF_TOKEN_INVALID',
      'UNSUPPORTED_MEDIA_TYPE',
      'CONFLICT',
    ]) {
      expect(ERROR_CODES[code]).toBe(code);
    }
  });
});

describe('enum structure', () => {
  it.each(Object.entries(ENUMS))('%s has unique values', (_name, enumObject) => {
    const values = Object.values(enumObject);
    expect(new Set(values).size).toBe(values.length);
  });

  it.each(Object.entries(ENUMS).filter(([name]) => name !== 'RFI_ACTIONS'))(
    '%s keys equal their values',
    (_name, enumObject) => {
      for (const [key, value] of Object.entries(enumObject)) expect(value).toBe(key);
    },
  );
});

describe('derived status groups', () => {
  it('OPEN = SUBMITTED, SCHEDULED, INSPECTED (BR-31)', () => {
    expect(OPEN_RFI_STATUSES).toEqual(['SUBMITTED', 'SCHEDULED', 'INSPECTED']);
  });

  it('LIVE = open plus APPROVED and PARTLY_APPROVED (BR-50)', () => {
    expect(LIVE_RFI_STATUSES).toEqual([
      'SUBMITTED',
      'SCHEDULED',
      'INSPECTED',
      'APPROVED',
      'PARTLY_APPROVED',
    ]);
  });

  it('every open status is live, and DRAFT, REJECTED and REVOKED are neither', () => {
    for (const s of OPEN_RFI_STATUSES) expect(LIVE_RFI_STATUSES).toContain(s);
    for (const s of ['DRAFT', 'REJECTED', 'REVOKED']) {
      expect(OPEN_RFI_STATUSES).not.toContain(s);
      expect(LIVE_RFI_STATUSES).not.toContain(s);
    }
  });

  it('only contains real RFI statuses', () => {
    for (const s of LIVE_RFI_STATUSES) expect(Object.values(RFI_STATUS)).toContain(s);
  });
});

describe('immutability', () => {
  it.each(Object.entries(ENUMS))('%s is frozen and cannot be changed', (_name, enumObject) => {
    expect(Object.isFrozen(enumObject)).toBe(true);
    const [firstKey] = Object.keys(enumObject);
    // ES modules run in strict mode, so writes to frozen objects throw
    expect(() => {
      enumObject[firstKey] = 'HACKED';
    }).toThrow(TypeError);
    expect(() => {
      enumObject.NEW_KEY = 'NEW_KEY';
    }).toThrow(TypeError);
    expect(() => {
      delete enumObject[firstKey];
    }).toThrow(TypeError);
    expect(enumObject[firstKey]).not.toBe('HACKED');
  });

  it.each([
    ['OPEN_RFI_STATUSES', OPEN_RFI_STATUSES],
    ['LIVE_RFI_STATUSES', LIVE_RFI_STATUSES],
  ])('%s cannot be modified', (_name, list) => {
    expect(Object.isFrozen(list)).toBe(true);
    expect(() => list.push('DRAFT')).toThrow(TypeError);
    expect(() => {
      list[0] = 'DRAFT';
    }).toThrow(TypeError);
  });
});

describe('package entry point', () => {
  it('re-exports every enum from @roadtrack/shared', () => {
    for (const [name, value] of Object.entries(ENUMS)) expect(shared[name]).toBe(value);
    expect(shared.OPEN_RFI_STATUSES).toBe(OPEN_RFI_STATUSES);
    expect(shared.LIVE_RFI_STATUSES).toBe(LIVE_RFI_STATUSES);
  });
});
