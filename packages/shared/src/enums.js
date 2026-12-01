// Domain vocabulary shared by the API, the web app and (from M2) the database.
//
// Every value below is taken verbatim from docs/ARCHITECTURE.md; the section
// is cited next to each enum. Enums are frozen objects mapping KEY -> value,
// so code reads RFI_STATUS.APPROVED instead of the bare string 'APPROVED',
// and any attempt to change an enum at runtime fails.

/** User roles (ARCHITECTURE §5, `user.role`). */
export const ROLES = Object.freeze({
  CONTRACTOR: 'CONTRACTOR',
  ENGINEER: 'ENGINEER',
  PROJECT_MANAGER: 'PROJECT_MANAGER',
  ADMIN: 'ADMIN',
});

/** RFI lifecycle states (ARCHITECTURE §7; REVOKED is the Variant B addition). */
export const RFI_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  SUBMITTED: 'SUBMITTED',
  SCHEDULED: 'SCHEDULED',
  INSPECTED: 'INSPECTED',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  PARTLY_APPROVED: 'PARTLY_APPROVED',
  REVOKED: 'REVOKED',
});

/**
 * "Open" RFIs: raised and awaiting a decision. They reserve their range on
 * the layer (BR-31, deviation C7). Drafts reserve nothing.
 */
export const OPEN_RFI_STATUSES = Object.freeze([
  RFI_STATUS.SUBMITTED,
  RFI_STATUS.SCHEDULED,
  RFI_STATUS.INSPECTED,
]);

/**
 * "Live" RFIs: open or (partly) approved, i.e. work that physically exists or
 * is under inspection. These receive risk flags (BR-50) and count as the next
 * layer having started (BR-41).
 */
export const LIVE_RFI_STATUSES = Object.freeze([
  ...OPEN_RFI_STATUSES,
  RFI_STATUS.APPROVED,
  RFI_STATUS.PARTLY_APPROVED,
]);

/** Actions on an RFI, exactly as named in the state-machine table (ARCHITECTURE §7). */
export const RFI_ACTIONS = Object.freeze({
  CREATE: 'create',
  EDIT: 'edit',
  SUBMIT: 'submit',
  SCHEDULE: 'schedule',
  INSPECT: 'inspect',
  APPROVE: 'approve',
  REJECT: 'reject',
  PART_APPROVE: 'partApprove',
  REVISE: 'revise',
  REVOKE: 'revoke',
});

/** Why an RFI row exists (ARCHITECTURE §5 `rfi.origin`, §8 revision tree). */
export const RFI_ORIGIN = Object.freeze({
  NEW: 'NEW',
  REJECTION_REVISION: 'REJECTION_REVISION',
  PARTIAL_LEFTOVER: 'PARTIAL_LEFTOVER',
  REVOCATION_REWORK: 'REVOCATION_REWORK',
});

/** How a risk flag ended (ARCHITECTURE §5 `risk_flag.resolution`, §11). */
export const FLAG_RESOLUTION = Object.freeze({
  CLEARED: 'CLEARED',
  REVOKED: 'REVOKED',
  SUPERSEDED: 'SUPERSEDED',
});

/** What triggered a revocation (ARCHITECTURE §5 `revocation.source`). */
export const REVOCATION_SOURCE = Object.freeze({
  LAB_TEST: 'LAB_TEST',
  FLAG_RESOLUTION: 'FLAG_RESOLUTION',
});

/**
 * Colours of the strip view (ARCHITECTURE §10, BR-43, deviation C5).
 * Values only: the painting priority (REVOKED > AT_RISK > APPROVED >
 * UNDER_INSPECTION > REJECTED > NOT_STARTED) is defined by the strip painter,
 * apps/api/src/domain/paint.js.
 */
export const STRIP_STATUS = Object.freeze({
  REVOKED: 'REVOKED',
  AT_RISK: 'AT_RISK',
  APPROVED: 'APPROVED',
  UNDER_INSPECTION: 'UNDER_INSPECTION',
  REJECTED: 'REJECTED',
  NOT_STARTED: 'NOT_STARTED',
});

/**
 * Machine-readable error codes returned in { error: { code } }.
 * Sources: ARCHITECTURE §16, the approved M1 blueprint (domain codes),
 * codes already used by the API and the shared package, and the M3
 * authentication and request-security codes (DEC-15). The HTTP status of
 * each code is defined in the API (apps/api/src/lib/httpStatus.js).
 */
export const ERROR_CODES = Object.freeze({
  // request handling (already used by the API)
  VALIDATION: 'VALIDATION',
  INVALID_JSON: 'INVALID_JSON',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  NOT_FOUND: 'NOT_FOUND',
  INTERNAL: 'INTERNAL',
  BUSY_RETRY: 'BUSY_RETRY',
  CONFLICT: 'CONFLICT',
  // authentication and request security (M3)
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  RATE_LIMITED: 'RATE_LIMITED',
  ORIGIN_NOT_ALLOWED: 'ORIGIN_NOT_ALLOWED',
  CSRF_TOKEN_INVALID: 'CSRF_TOKEN_INVALID',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  // shared value types
  INVALID_CHAINAGE: 'INVALID_CHAINAGE',
  INVALID_RANGE: 'INVALID_RANGE',
  // state machine and permissions
  INVALID_TRANSITION: 'INVALID_TRANSITION',
  FORBIDDEN_ROLE: 'FORBIDDEN_ROLE',
  FORBIDDEN_SCOPE: 'FORBIDDEN_SCOPE',
  STALE_RFI: 'STALE_RFI',
  // business rules
  RANGE_OUTSIDE_PACKAGE: 'RANGE_OUTSIDE_PACKAGE',
  OVERLAP: 'OVERLAP',
  LAYER_NOT_CERTIFIED: 'LAYER_NOT_CERTIFIED',
  AT_RISK: 'AT_RISK',
  REASON_REQUIRED: 'REASON_REQUIRED',
  LAB_REF_REQUIRED: 'LAB_REF_REQUIRED',
  // Variant B
  ALREADY_REVOKED: 'ALREADY_REVOKED',
  CLEAR_GUARD: 'CLEAR_GUARD',
});
