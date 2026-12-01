import { describe, expect, it } from 'vitest';
import { AppError } from '../../../src/lib/errors.js';
import { constraintOf, mapDbError, sqlstateOf } from '../../../src/db/errors.js';

// Error objects below reproduce the shapes observed with Prisma 7.10.1 +
// @prisma/adapter-pg 7.10.1 + pg 8.23.1 against PostgreSQL 17 (see the header
// of src/db/errors.js). The integration suite checks them against a live server.

class PrismaClientKnownRequestError extends Error {
  constructor(message, { code, meta }) {
    super(message);
    this.name = 'PrismaClientKnownRequestError';
    this.code = code;
    this.meta = meta;
    this.clientVersion = '7.10.1';
  }
}

class DriverAdapterError extends Error {
  constructor(cause) {
    super(cause.message ?? cause.originalMessage);
    this.name = 'DriverAdapterError';
    this.cause = cause;
  }
}

const postgresCause = (code, message, extra = {}) => ({
  originalCode: code,
  originalMessage: message,
  kind: 'postgres',
  code,
  severity: 'ERROR',
  message,
  ...extra,
});

/** A raw-query error (P2010) carrying a 'postgres' cause. */
const rawError = (code, message) =>
  new PrismaClientKnownRequestError(`Raw query failed. Code: ${code}. Message: ${message}`, {
    code: 'P2010',
    meta: {
      driverAdapterError: { name: 'DriverAdapterError', cause: postgresCause(code, message) },
    },
  });

const exclusion = (name) =>
  rawError('23P01', `conflicting key value violates exclusion constraint "${name}"`);

const p2002 = new PrismaClientKnownRequestError('Unique constraint failed on the constraint', {
  code: 'P2002',
  meta: {
    modelName: 'ApprovalSegment',
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        originalCode: '23505',
        originalMessage:
          'duplicate key value violates unique constraint "approval_segment_rfi_id_key"',
        kind: 'UniqueConstraintViolation',
        constraint: { index: 'approval_segment_rfi_id_key' },
        table: 'approval_segment',
      },
    },
  },
});

const p2034 = new PrismaClientKnownRequestError('Transaction failed due to a write conflict', {
  code: 'P2034',
  meta: {
    modelName: 'Rfi',
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        originalCode: '40001',
        originalMessage: 'could not serialize access due to concurrent update',
        kind: 'TransactionWriteConflict',
      },
    },
  },
});

const p2028 = new PrismaClientKnownRequestError(
  'Transaction API error: Unable to start a transaction in the given time.',
  { code: 'P2028', meta: {} },
);

const commitError = new DriverAdapterError(postgresCause('RT009', 'approval state mismatch'));

function pgError(code, message, constraint) {
  const err = new Error(message);
  err.name = 'error';
  err.severity = 'ERROR';
  err.code = code;
  err.constraint = constraint;
  return err;
}

describe('sqlstateOf', () => {
  it('reads the SQLSTATE from every observed shape', () => {
    expect(sqlstateOf(rawError('55P03', 'canceling statement due to lock timeout'))).toBe('55P03');
    expect(sqlstateOf(p2002)).toBe('23505');
    expect(sqlstateOf(p2034)).toBe('40001');
    expect(sqlstateOf(commitError)).toBe('RT009');
    expect(sqlstateOf(pgError('RT001', 'lock not held'))).toBe('RT001');
  });

  it('derives the SQLSTATE of Prisma codes that carry no adapter metadata', () => {
    expect(sqlstateOf(new PrismaClientKnownRequestError('x', { code: 'P2034' }))).toBe('40001');
    expect(sqlstateOf(new PrismaClientKnownRequestError('x', { code: 'P2002' }))).toBe('23505');
    expect(sqlstateOf(new PrismaClientKnownRequestError('x', { code: 'P2003' }))).toBe('23503');
  });

  it('is undefined for errors that do not come from the database', () => {
    expect(sqlstateOf(new Error('boom'))).toBeUndefined();
    expect(sqlstateOf(p2028)).toBeUndefined();
    expect(sqlstateOf(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBeUndefined();
    // A Prisma code looks like a SQLSTATE but is not one.
    expect(sqlstateOf(Object.assign(new Error('x'), { code: 'P2025' }))).toBeUndefined();
    expect(sqlstateOf(null)).toBeUndefined();
    expect(sqlstateOf(undefined)).toBeUndefined();
    expect(sqlstateOf('text')).toBeUndefined();
    // Adapter errors without a usable code (e.g. an unsupported column type).
    const unsupported = new PrismaClientKnownRequestError('Failed to deserialize', {
      code: 'P2010',
      meta: { driverAdapterError: { cause: { kind: 'UnsupportedNativeDataType', type: 'void' } } },
    });
    expect(sqlstateOf(unsupported)).toBeUndefined();
  });
});

describe('constraintOf', () => {
  it('reads classified constraint names and parses PostgreSQL messages', () => {
    expect(constraintOf(p2002)).toBe('approval_segment_rfi_id_key');
    expect(constraintOf(exclusion('rfi_open_no_overlap'))).toBe('rfi_open_no_overlap');
    const check = rawError(
      '23514',
      'new row for relation "rfi" violates check constraint "rfi_range_ck"',
    );
    expect(constraintOf(check)).toBe('rfi_range_ck');
    expect(constraintOf(pgError('23P01', 'x', 'revocation_no_double'))).toBe(
      'revocation_no_double',
    );
    expect(constraintOf(pgError('23P01', 'violates exclusion constraint "plan_one_active"'))).toBe(
      'plan_one_active',
    );
  });

  it('accepts other constraint encodings', () => {
    const withName = rawError('23505', 'dup');
    withName.meta.driverAdapterError.cause.constraint = { name: 'some_key' };
    expect(constraintOf(withName)).toBe('some_key');
    const asString = rawError('23505', 'dup');
    asString.meta.driverAdapterError.cause.constraint = 'other_key';
    expect(constraintOf(asString)).toBe('other_key');
  });

  it('is undefined when no constraint is involved', () => {
    expect(constraintOf(rawError('55P03', 'lock timeout'))).toBeUndefined();
    expect(constraintOf(pgError('RT001', 'lock not held'))).toBeUndefined();
    expect(constraintOf(new Error('boom'))).toBeUndefined();
    expect(constraintOf(null)).toBeUndefined();
  });
});

describe('mapDbError', () => {
  const cases = [
    ['55P03 lock timeout', rawError('55P03', 'canceling statement'), 503, 'BUSY_RETRY'],
    ['40001 serialization (P2034)', p2034, 503, 'BUSY_RETRY'],
    ['40P01 deadlock', rawError('40P01', 'deadlock detected'), 503, 'BUSY_RETRY'],
    ['P2028 transaction API', p2028, 503, 'BUSY_RETRY'],
    ['RT002 DB5 overlap', rawError('RT002', 'segment overlaps'), 409, 'OVERLAP'],
    ['RT003 DB6 overlap', rawError('RT003', 'submission overlaps'), 409, 'OVERLAP'],
    ['23P01 rfi_open_no_overlap', exclusion('rfi_open_no_overlap'), 409, 'OVERLAP'],
    ['23P01 revocation_no_double', exclusion('revocation_no_double'), 409, 'ALREADY_REVOKED'],
    [
      '23P01 rfi_one_revision_per_rejection',
      exclusion('rfi_one_revision_per_rejection'),
      409,
      'INVALID_TRANSITION',
    ],
    [
      '23P01 rfi_one_rework_per_revocation',
      exclusion('rfi_one_rework_per_revocation'),
      409,
      'INVALID_TRANSITION',
    ],
    ['23P01 other exclusion', exclusion('rfi_siblings_disjoint'), 409, 'OVERLAP'],
    ['23505 approval_segment_rfi_id_key', p2002, 409, 'INVALID_TRANSITION'],
    ['RT001 lock not held', rawError('RT001', 'package lock not held'), 500, 'INTERNAL'],
    ['RT009 at COMMIT', commitError, 500, 'INTERNAL'],
    ['23514 check', rawError('23514', 'violates check constraint "rfi_range_ck"'), 500, 'INTERNAL'],
    // Since M3 (DEC-15) any other unique violation is a 409 conflict, not a 500.
    [
      '23505 other unique',
      rawError('23505', 'unique constraint "company_name_key"'),
      409,
      'CONFLICT',
    ],
    ['raw pg RT003', pgError('RT003', 'overlap'), 409, 'OVERLAP'],
  ];

  it.each(cases)('%s -> %i %s', (_label, err, status, code) => {
    const mapped = mapDbError(err);
    expect(mapped).toBeInstanceOf(AppError);
    expect(mapped.status).toBe(status);
    expect(mapped.code).toBe(code);
    expect(mapped.cause).toBe(err);
  });

  it('never exposes database text in the client message', () => {
    for (const [, err] of cases) {
      const { message } = mapDbError(err);
      expect(message).not.toMatch(/constraint|relation|SQLSTATE|RT0|Prisma|lock timeout|"/i);
    }
    expect(mapDbError(commitError).message).toBe('An unexpected error occurred.');
  });

  it('keeps sqlstate and constraint for logging', () => {
    const mapped = mapDbError(exclusion('rfi_open_no_overlap'));
    expect(mapped.sqlstate).toBe('23P01');
    expect(mapped.constraint).toBe('rfi_open_no_overlap');
  });

  it('names the field of a known unique key, and only of a known one (DEC-15)', () => {
    const email = mapDbError(rawError('23505', 'unique constraint "app_user_email_key"'));
    expect(email).toMatchObject({ status: 409, code: 'CONFLICT', details: { field: 'email' } });
    expect(email.message).toBe('This email is already in use.');
    const unknown = mapDbError(rawError('23505', 'unique constraint "something_key"'));
    expect(unknown).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(unknown.details).toBeUndefined();
    expect(unknown.message).toBe('This conflicts with an existing record.');
  });

  it('explains lock timeouts as a retryable busy state', () => {
    expect(mapDbError(rawError('55P03', 'x')).message).toMatch(/busy.*retry/i);
  });

  it('returns other errors unchanged', () => {
    const appError = new AppError(409, 'STALE_RFI', 'Already approved');
    expect(mapDbError(appError)).toBe(appError);
    const plain = new Error('boom');
    expect(mapDbError(plain)).toBe(plain);
    const validation = Object.assign(new Error('Argument `name` must not be null.'), {
      name: 'PrismaClientValidationError',
    });
    expect(mapDbError(validation)).toBe(validation);
    expect(mapDbError(undefined)).toBeUndefined();
  });
});
