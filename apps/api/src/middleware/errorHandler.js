import { ERROR_CODES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { statusFor } from '../lib/httpStatus.js';
import { DomainError } from '../domain/errors.js';
import { mapDbError } from '../db/errors.js';

const INTERNAL = { code: ERROR_CODES.INTERNAL, message: 'An unexpected error occurred.' };
const NOT_FOUND = { code: ERROR_CODES.NOT_FOUND, message: 'Not found.' };

/** Domain errors get their status from the central table (DEC-15). */
function fromDomain(err) {
  // Out of scope must be indistinguishable from "does not exist" (BR-61):
  // the domain's explanation would reveal that the resource exists.
  if (err.code === ERROR_CODES.FORBIDDEN_SCOPE) return { status: 404, body: { ...NOT_FOUND } };
  const body = { code: err.code, message: err.message };
  if (err.details !== undefined) body.details = err.details;
  return { status: statusFor(err.code), body };
}

/**
 * Converts every error into the standard envelope
 * { error: { code, message, details? } }. Unexpected errors are logged in
 * full but reported to the client without internals (no stack traces).
 */
export function errorHandler({ logger }) {
  // Express recognises error middleware by its four parameters.
  return (err, req, res, _next) => {
    let status = 500;
    let body = { ...INTERNAL };
    const error = mapDbError(err); // database errors become AppErrors

    if (error instanceof AppError) {
      status = error.status;
      body = { code: error.code, message: error.message };
      if (error.details !== undefined) body.details = error.details;
    } else if (error instanceof DomainError) {
      ({ status, body } = fromDomain(error));
    } else if (error?.type === 'entity.parse.failed') {
      status = 400;
      body = { code: ERROR_CODES.INVALID_JSON, message: 'Request body is not valid JSON.' };
    } else if (error?.type === 'entity.too.large') {
      status = 413;
      body = { code: ERROR_CODES.PAYLOAD_TOO_LARGE, message: 'Request body is too large.' };
    }

    if (status >= 500) {
      logger.error({ err, requestId: req.id }, 'unhandled error');
    }
    if (error instanceof AppError && error.retryAfterSeconds !== undefined) {
      res.set('Retry-After', String(error.retryAfterSeconds));
    }
    res.status(status).json({ error: body });
  };
}
