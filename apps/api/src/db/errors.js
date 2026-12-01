// Database error mapping (ARCHITECTURE §13, §16).
//
// Database errors reach the application in several shapes. Observed with
// Prisma 7.10.1 + @prisma/adapter-pg 7.10.1 + pg 8.23.1 on PostgreSQL 17:
//
// 1. PrismaClientKnownRequestError from a statement inside the transaction.
//    `code` is a Prisma code: P2002 (unique), P2003 (foreign key), P2034
//    (40001/40P01 from a model query), P2039 (other database error from a
//    model query) or P2010 (any error from $executeRaw/$queryRaw). The
//    SQLSTATE is always at `meta.driverAdapterError.cause.originalCode`.
//    `cause.kind` is either 'postgres' (with `code`, `message`, `detail`) or a
//    classified kind (UniqueConstraintViolation, ForeignKeyConstraintViolation,
//    NullConstraintViolation, TransactionWriteConflict) where the constraint
//    name, if any, is at `cause.constraint.index`.
// 2. A bare DriverAdapterError (name 'DriverAdapterError', no Prisma code)
//    thrown by COMMIT, e.g. by a DEFERRABLE INITIALLY DEFERRED constraint
//    trigger. The SQLSTATE is at `cause.originalCode`.
// 3. PrismaClientKnownRequestError P2028 (no SQLSTATE): the interactive
//    transaction could not start within `maxWait` (pool exhausted) or ran
//    past its `timeout`.
// 4. A raw `pg` DatabaseError (tests, scripts): `code` is the SQLSTATE and
//    `constraint` the constraint name.
//
// For exclusion and check violations the adapter keeps no constraint field,
// so the name is read from the PostgreSQL message (`... constraint "name"`).
//
// This module deliberately imports nothing from Prisma, so it is testable
// without a generated client.
import { ERROR_CODES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';

const SQLSTATE = /^[0-9A-Z]{5}$/;
const CONSTRAINT_IN_MESSAGE = /constraint "([^"]+)"/;

/** The driver-adapter cause object carried by a Prisma or adapter error, if any. */
function adapterCause(err) {
  const fromMeta = err?.meta?.driverAdapterError?.cause;
  if (fromMeta !== null && typeof fromMeta === 'object') return fromMeta;
  if (err?.name === 'DriverAdapterError' && err.cause !== null && typeof err.cause === 'object') {
    return err.cause;
  }
  return undefined;
}

/** True for a raw `pg` DatabaseError (its `code` is a SQLSTATE). */
function isPgError(err) {
  return (
    err !== null &&
    typeof err === 'object' &&
    typeof err.severity === 'string' &&
    typeof err.code === 'string' &&
    SQLSTATE.test(err.code)
  );
}

/**
 * The PostgreSQL SQLSTATE behind an error, or undefined when the error does
 * not come from the database.
 * @param {unknown} err
 * @returns {string | undefined}
 */
export function sqlstateOf(err) {
  const cause = adapterCause(err);
  if (cause !== undefined) {
    for (const value of [cause.originalCode, cause.code]) {
      if (typeof value === 'string' && SQLSTATE.test(value)) return value;
    }
  }
  if (isPgError(err)) return err.code;
  // Prisma codes that imply a SQLSTATE even without adapter metadata.
  if (err?.code === 'P2034') return '40001';
  if (err?.code === 'P2002') return '23505';
  if (err?.code === 'P2003') return '23503';
  return undefined;
}

/**
 * The name of the violated constraint, or undefined.
 * @param {unknown} err
 * @returns {string | undefined}
 */
export function constraintOf(err) {
  const cause = adapterCause(err);
  if (cause !== undefined) {
    const c = cause.constraint;
    if (typeof c === 'string' && c !== '') return c;
    if (c !== null && typeof c === 'object') {
      if (typeof c.index === 'string') return c.index;
      if (typeof c.name === 'string') return c.name;
    }
    for (const text of [cause.originalMessage, cause.message]) {
      const match = typeof text === 'string' ? CONSTRAINT_IN_MESSAGE.exec(text) : null;
      if (match) return match[1];
    }
    return undefined;
  }
  if (isPgError(err)) {
    if (typeof err.constraint === 'string' && err.constraint !== '') return err.constraint;
    const match = CONSTRAINT_IN_MESSAGE.exec(err.message ?? '');
    return match ? match[1] : undefined;
  }
  return undefined;
}

const BUSY_MESSAGE =
  'The package is busy with another change. Nothing was saved; please retry in a moment.';
const INTERNAL_MESSAGE = 'An unexpected error occurred.';
const OVERLAP_MESSAGE =
  'The range overlaps a range that is already open or approved on this layer.';

/** 23P01 exclusion constraints that are not plain overlaps. */
const EXCLUSION_RULES = {
  revocation_no_double: {
    status: 409,
    code: ERROR_CODES.ALREADY_REVOKED,
    message: 'Part of this range has already been revoked.',
  },
  rfi_one_revision_per_rejection: {
    status: 409,
    code: ERROR_CODES.INVALID_TRANSITION,
    message: 'This rejected RFI already has a revision.',
  },
  rfi_one_rework_per_revocation: {
    status: 409,
    code: ERROR_CODES.INVALID_TRANSITION,
    message: 'This revocation already has a rework RFI.',
  },
  rfi_open_no_overlap: {
    status: 409,
    code: ERROR_CODES.OVERLAP,
    message: 'The range overlaps another open RFI on this layer.',
  },
};

/** Unique indexes whose violation means "this was already done". */
const UNIQUE_RULES = {
  approval_segment_rfi_id_key: {
    status: 409,
    code: ERROR_CODES.INVALID_TRANSITION,
    message: 'This RFI has already been decided.',
  },
};

/** Unique keys whose field may be named in a 409 CONFLICT response. */
const UNIQUE_FIELDS = {
  app_user_email_key: 'email',
  company_name_key: 'name',
  project_code_key: 'code',
  package_code_key: 'code',
  layer_code_key: 'code',
  layer_sequence_key: 'sequence',
};

function classify(state, constraint, prismaCode) {
  if (state === '55P03' || state === '40001' || state === '40P01' || prismaCode === 'P2028') {
    return { status: 503, code: ERROR_CODES.BUSY_RETRY, message: BUSY_MESSAGE };
  }
  if (state === 'RT002' || state === 'RT003') {
    return {
      status: 409,
      code: ERROR_CODES.OVERLAP,
      message: 'The range overlaps approved coverage on this layer.',
    };
  }
  if (state === '23P01') {
    return (
      EXCLUSION_RULES[constraint] ?? {
        status: 409,
        code: ERROR_CODES.OVERLAP,
        message: OVERLAP_MESSAGE,
      }
    );
  }
  if (state === '23505' && UNIQUE_RULES[constraint] !== undefined) {
    return UNIQUE_RULES[constraint];
  }
  if (state === '23505') {
    // Any other unique key (e-mail, codes, names): a conflict with an
    // existing record, not a server fault (DEC-15). The field is named only
    // for keys whose meaning is clear to a client.
    const field = UNIQUE_FIELDS[constraint];
    return {
      status: 409,
      code: ERROR_CODES.CONFLICT,
      message:
        field === undefined
          ? 'This conflicts with an existing record.'
          : `This ${field} is already in use.`,
      details: field === undefined ? undefined : { field },
    };
  }
  // RT001 and RT004–RT013 signal a programming error (the application should
  // have refused the command first); so does any other database failure.
  return { status: 500, code: ERROR_CODES.INTERNAL, message: INTERNAL_MESSAGE };
}

/**
 * Converts a database error into an AppError that is safe to show to API
 * clients. The original error is kept as `cause` (with `sqlstate` and
 * `constraint` for logging); 500 responses never carry database text.
 * Errors that do not come from the database (including AppErrors thrown by
 * command code) are returned unchanged.
 * @param {unknown} err
 * @returns {unknown} an AppError, or `err` itself
 */
export function mapDbError(err) {
  if (err instanceof AppError) return err;
  const state = sqlstateOf(err);
  const prismaCode = err?.code === 'P2028' ? 'P2028' : undefined;
  if (state === undefined && prismaCode === undefined) return err;
  const constraint = constraintOf(err);
  const { status, code, message, details } = classify(state, constraint, prismaCode);
  const mapped = new AppError(status, code, message, details);
  mapped.cause = err;
  mapped.sqlstate = state;
  mapped.constraint = constraint;
  return mapped;
}
