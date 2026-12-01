// HTTP status of every error code (ARCHITECTURE §16, DEC-15). Domain errors
// carry no HTTP status; this table is the single place that decides it.
import { ERROR_CODES as C } from '@roadtrack/shared';

export const HTTP_STATUS = Object.freeze({
  // malformed input
  [C.VALIDATION]: 400,
  [C.INVALID_JSON]: 400,
  [C.INVALID_CHAINAGE]: 400,
  [C.INVALID_RANGE]: 400,
  [C.REASON_REQUIRED]: 400,
  [C.LAB_REF_REQUIRED]: 400,
  // authentication and request security
  [C.UNAUTHENTICATED]: 401,
  [C.INVALID_CREDENTIALS]: 401,
  [C.FORBIDDEN_ROLE]: 403,
  [C.ORIGIN_NOT_ALLOWED]: 403,
  [C.CSRF_TOKEN_INVALID]: 403,
  [C.NOT_FOUND]: 404,
  [C.FORBIDDEN_SCOPE]: 404, // BR-61: out of scope looks exactly like "not found"
  [C.PAYLOAD_TOO_LARGE]: 413,
  [C.UNSUPPORTED_MEDIA_TYPE]: 415,
  [C.RATE_LIMITED]: 429,
  // conflicts with the current state
  [C.INVALID_TRANSITION]: 409,
  [C.STALE_RFI]: 409,
  [C.OVERLAP]: 409,
  [C.CONFLICT]: 409,
  // business rules
  [C.RANGE_OUTSIDE_PACKAGE]: 422,
  [C.LAYER_NOT_CERTIFIED]: 422,
  [C.AT_RISK]: 422,
  [C.ALREADY_REVOKED]: 422,
  [C.CLEAR_GUARD]: 422,
  // server side
  [C.INTERNAL]: 500,
  [C.BUSY_RETRY]: 503,
});

/** Status for a code; unknown codes are server errors. */
export const statusFor = (code) => (Object.hasOwn(HTTP_STATUS, code) ? HTTP_STATUS[code] : 500);
