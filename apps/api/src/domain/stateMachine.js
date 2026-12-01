// RFI state machine (ARCHITECTURE §7).
//
// TRANSITIONS below is the single source of truth: which action may be taken
// from which statuses, by which role, under which scope, and what status it
// leads to. assertTransition and allowedActions both evaluate the SAME table
// through the SAME function, so they cannot disagree.
//
// The state machine decides ELIGIBILITY only: role, scope and current status.
// Data-dependent guards in §7 belong elsewhere:
//   - layer rule, overlap rule, open risk flags -> rule pipeline (M1.7)
//   - proper sub-range of a partial approval    -> revisions (M1.8)
//   - revocation range within approved coverage -> cascade (M1.9)
//   - at most one revision per rejection        -> database + service (M2/M4)
//
// Checks run in this order: inputs -> action -> role -> scope -> status.
// Scope is checked before status so that someone outside the RFI's company
// or package learns nothing about its status (out of scope = 404, BR-61).

import { z } from 'zod';
import { ERROR_CODES, RFI_ACTIONS, RFI_STATUS, ROLES, rangeSchema } from '@roadtrack/shared';
import { DomainError } from './errors.js';
import { isAssignedTo, isContractorOf } from './access.js';

const SCOPE = Object.freeze({
  /** the actor's company is the package's contractor company */
  CONTRACTOR_COMPANY: 'CONTRACTOR_COMPANY',
  /** the actor is an engineer assigned to the package */
  ASSIGNED_PACKAGE: 'ASSIGNED_PACKAGE',
});

const { CONTRACTOR, ENGINEER } = ROLES;
const S = RFI_STATUS;

/**
 * The §7 transition table, in its documented order.
 * `from: null` means the action creates an RFI (no current status).
 * `to` is the resulting status; for `revise` it is the status of the NEW
 * revision (the rejected RFI itself stays REJECTED). `revoke` has two
 * possible outcomes, chosen by whether any approved metres remain.
 */
export const TRANSITIONS = Object.freeze({
  [RFI_ACTIONS.CREATE]: rule(null, CONTRACTOR, SCOPE.CONTRACTOR_COMPANY, S.DRAFT),
  [RFI_ACTIONS.EDIT]: rule([S.DRAFT], CONTRACTOR, SCOPE.CONTRACTOR_COMPANY, S.DRAFT),
  [RFI_ACTIONS.SUBMIT]: rule([S.DRAFT], CONTRACTOR, SCOPE.CONTRACTOR_COMPANY, S.SUBMITTED),
  [RFI_ACTIONS.SCHEDULE]: rule([S.SUBMITTED], ENGINEER, SCOPE.ASSIGNED_PACKAGE, S.SCHEDULED),
  [RFI_ACTIONS.INSPECT]: rule([S.SCHEDULED], ENGINEER, SCOPE.ASSIGNED_PACKAGE, S.INSPECTED),
  [RFI_ACTIONS.APPROVE]: rule([S.INSPECTED], ENGINEER, SCOPE.ASSIGNED_PACKAGE, S.APPROVED),
  [RFI_ACTIONS.REJECT]: rule([S.INSPECTED], ENGINEER, SCOPE.ASSIGNED_PACKAGE, S.REJECTED),
  [RFI_ACTIONS.PART_APPROVE]: rule(
    [S.INSPECTED],
    ENGINEER,
    SCOPE.ASSIGNED_PACKAGE,
    S.PARTLY_APPROVED,
  ),
  [RFI_ACTIONS.REVISE]: rule([S.REJECTED], CONTRACTOR, SCOPE.CONTRACTOR_COMPANY, S.DRAFT),
  [RFI_ACTIONS.REVOKE]: rule(
    [S.APPROVED, S.PARTLY_APPROVED],
    ENGINEER,
    SCOPE.ASSIGNED_PACKAGE,
    Object.freeze([S.REVOKED, S.PARTLY_APPROVED]),
  ),
});

function rule(from, role, scope, to) {
  return Object.freeze({ from: from && Object.freeze(from), role, scope, to });
}

// ---------- input validation ----------

const STATUSES = new Set(Object.values(RFI_STATUS));
const ROLE_VALUES = new Set(Object.values(ROLES));
const isId = (value) => Number.isSafeInteger(value) && value > 0;
/** "No RFI" may be written as null or undefined (e.g. for create). */
const isAbsent = (value) => value === null || value === undefined;

function invalid(message, details) {
  return new DomainError(ERROR_CODES.VALIDATION, message, details);
}

function checkActor(actor) {
  if (actor === null || typeof actor !== 'object') return invalid('An actor is required');
  if (!ROLE_VALUES.has(actor.role)) {
    return invalid(`Unknown role ${JSON.stringify(actor.role)}`, { role: actor.role });
  }
  if (!Array.isArray(actor.packageIds) || !actor.packageIds.every(isId)) {
    return invalid('Actor packageIds must be a list of package ids');
  }
  if (actor.companyId !== undefined && !isId(actor.companyId)) {
    return invalid('Actor companyId must be a positive whole number');
  }
  if (actor.role === CONTRACTOR && actor.companyId === undefined) {
    return invalid('A contractor must belong to a company');
  }
  return null;
}

function checkPackage(pkg) {
  if (pkg === null || typeof pkg !== 'object') return invalid('A package is required');
  if (!isId(pkg.id)) return invalid('Package id must be a positive whole number');
  if (!isId(pkg.contractorCompanyId)) {
    return invalid('Package contractorCompanyId must be a positive whole number');
  }
  return null;
}

function checkRfi(rfi, action, pkg) {
  const creates = TRANSITIONS[action].from === null;
  if (creates) {
    return isAbsent(rfi) ? null : invalid(`${action} does not take an existing RFI`);
  }
  if (rfi === null || typeof rfi !== 'object') return invalid(`${action} requires an RFI`);
  if (!STATUSES.has(rfi.status)) {
    return invalid(`Unknown RFI status ${JSON.stringify(rfi.status)}`, { status: rfi.status });
  }
  if (rfi.packageId !== pkg.id) {
    return invalid('The RFI does not belong to the given package', {
      rfiPackageId: rfi.packageId,
      packageId: pkg.id,
    });
  }
  if (rfi.companyId !== pkg.contractorCompanyId) {
    return invalid("The RFI's company does not match the package's contractor company");
  }
  return null;
}

function checkAction(action) {
  return Object.hasOwn(TRANSITIONS, action)
    ? null
    : invalid(`Unknown action ${JSON.stringify(action)}`, { action });
}

// ---------- eligibility (shared by assertTransition and allowedActions) ----------

// The role has already been checked to be the rule's role, so the access.js
// predicates (which also check the role) reduce to the scope test.
function inScope(scope, actor, pkg) {
  if (scope === SCOPE.CONTRACTOR_COMPANY) return isContractorOf(actor, pkg);
  return isAssignedTo(actor, pkg);
}

function article(word) {
  return /^[AEIOU]/i.test(word) ? `an ${word}` : `a ${word}`;
}

/**
 * Returns null when the actor may take the action now, otherwise the
 * DomainError explaining why not. Inputs must already be valid.
 */
function eligibility(rfi, action, actor, pkg) {
  const t = TRANSITIONS[action];
  if (actor.role !== t.role) {
    return new DomainError(
      ERROR_CODES.FORBIDDEN_ROLE,
      `Only ${article(t.role.toLowerCase())} can ${action} an RFI`,
      { action, role: actor.role, requiredRole: t.role },
    );
  }
  if (!inScope(t.scope, actor, pkg)) {
    const message =
      t.scope === SCOPE.CONTRACTOR_COMPANY
        ? `This package belongs to another contractor company`
        : `You are not assigned to package ${pkg.code ?? pkg.id}`;
    return new DomainError(ERROR_CODES.FORBIDDEN_SCOPE, message, { action, packageId: pkg.id });
  }
  if (t.from !== null && !t.from.includes(rfi.status)) {
    return new DomainError(
      ERROR_CODES.INVALID_TRANSITION,
      `Cannot ${action} an RFI in status ${rfi.status}; ${action} requires status ${t.from.join(' or ')}`,
      { action, status: rfi.status, allowedFrom: t.from },
    );
  }
  return null;
}

function validateInputs(rfi, action, actor, pkg) {
  const problem =
    checkAction(action) ?? checkActor(actor) ?? checkPackage(pkg) ?? checkRfi(rfi, action, pkg);
  if (problem) throw problem;
}

/**
 * Checks that the actor may take the action on the RFI now and returns the
 * resulting status. For `create`, pass `rfi` as null.
 *
 * `revoke` has two possible outcomes (§7: REVOKED or PARTLY_APPROVED). The
 * state machine cannot know whether approved metres remain, so the caller
 * passes `{ fullyRevoked }` (computed by the cascade, M1.9) as `outcome`.
 *
 * @param {import('./types.js').Rfi | null} rfi
 * @param {string} action one of RFI_ACTIONS
 * @param {import('./types.js').Actor} actor
 * @param {import('./types.js').Package} pkg
 * @param {{ fullyRevoked?: boolean }} [outcome] required for revoke only
 * @returns {string} the resulting RFI status
 * @throws {DomainError} VALIDATION, FORBIDDEN_ROLE, FORBIDDEN_SCOPE or INVALID_TRANSITION
 */
export function assertTransition(rfi, action, actor, pkg, outcome) {
  validateInputs(rfi, action, actor, pkg);
  const problem = eligibility(rfi, action, actor, pkg);
  if (problem) throw problem;

  const { to } = TRANSITIONS[action];
  if (action !== RFI_ACTIONS.REVOKE) return to;
  if (typeof outcome?.fullyRevoked !== 'boolean') {
    throw invalid('revoke needs { fullyRevoked: true | false } to decide the resulting status');
  }
  return outcome.fullyRevoked ? RFI_STATUS.REVOKED : RFI_STATUS.PARTLY_APPROVED;
}

/**
 * The actions the actor may take on the RFI now, in §7 order. With `rfi`
 * null, only `create` can be offered. Used by the API so the UI only shows
 * valid buttons (it never decides rules itself).
 * @param {import('./types.js').Rfi | null} rfi
 * @param {import('./types.js').Actor} actor
 * @param {import('./types.js').Package} pkg
 * @returns {ReadonlyArray<string>}
 * @throws {DomainError} VALIDATION when the inputs are malformed
 */
export function allowedActions(rfi, actor, pkg) {
  const problem = checkActor(actor) ?? checkPackage(pkg);
  if (problem) throw problem;
  const creating = isAbsent(rfi);
  const candidates = Object.keys(TRANSITIONS).filter(
    (action) => (TRANSITIONS[action].from === null) === creating,
  );
  if (!creating) {
    const rfiProblem = checkRfi(rfi, candidates[0], pkg);
    if (rfiProblem) throw rfiProblem;
  }
  return Object.freeze(
    candidates.filter((action) => eligibility(rfi, action, actor, pkg) === null),
  );
}

// ---------- action payloads ----------

const required = (name) =>
  z
    .string({ error: `${name} is required` })
    .refine((value) => value.trim() !== '', { error: `${name} must not be blank` });

const epochMillis = z
  .number({ error: 'scheduledFor is required (epoch milliseconds)' })
  .int({ error: 'scheduledFor must be whole epoch milliseconds' })
  .min(0, { error: 'scheduledFor cannot be before 1970-01-01' })
  .max(Number.MAX_SAFE_INTEGER, { error: 'scheduledFor is out of range' });

const EMPTY = z.object({}).strict();

/**
 * Required input per action (§7 guards, BR-12), with field names taken from
 * the §5 columns in camelCase. Objects are strict: unknown fields are
 * rejected, never silently ignored. Actions without §7 input take none.
 */
const PAYLOADS = Object.freeze({
  [RFI_ACTIONS.CREATE]: EMPTY,
  [RFI_ACTIONS.EDIT]: EMPTY,
  [RFI_ACTIONS.SUBMIT]: EMPTY,
  [RFI_ACTIONS.SCHEDULE]: z.object({ scheduledFor: epochMillis }).strict(),
  [RFI_ACTIONS.INSPECT]: z.object({ inspectionNotes: required('inspectionNotes') }).strict(),
  [RFI_ACTIONS.APPROVE]: EMPTY,
  [RFI_ACTIONS.REJECT]: z.object({ reason: required('reason') }).strict(),
  [RFI_ACTIONS.PART_APPROVE]: z
    .object({ approvedRange: rangeSchema, reason: required('reason') })
    .strict(),
  [RFI_ACTIONS.REVISE]: EMPTY,
  [RFI_ACTIONS.REVOKE]: z
    .object({ range: rangeSchema, reason: required('reason'), labTestRef: required('labTestRef') })
    .strict(),
});

function codeFor(issues) {
  const fields = new Set(issues.map((issue) => issue.path[0]));
  if (fields.size === 1 && fields.has('reason')) return ERROR_CODES.REASON_REQUIRED;
  if (fields.size === 1 && fields.has('labTestRef')) return ERROR_CODES.LAB_REF_REQUIRED;
  return ERROR_CODES.VALIDATION;
}

/**
 * Validates the input an action requires and returns it in domain form
 * (ranges become frozen ranges). Omitting the payload is the same as {}.
 *
 * Error codes: REASON_REQUIRED when only the reason is wrong,
 * LAB_REF_REQUIRED when only the lab test reference is wrong, VALIDATION
 * otherwise; details.issues lists every problem with its field.
 *
 * @param {string} action one of RFI_ACTIONS
 * @param {unknown} [payload]
 * @returns {Readonly<Record<string, unknown>>}
 * @throws {DomainError}
 */
export function validateActionPayload(action, payload = {}) {
  const problem = checkAction(action);
  if (problem) throw problem;
  const result = PAYLOADS[action].safeParse(payload);
  if (result.success) return Object.freeze(result.data);

  const issues = result.error.issues.map((issue) => ({
    field: issue.path.join('.') || '(payload)',
    message: issue.message,
  }));
  throw new DomainError(
    codeFor(result.error.issues),
    `Invalid ${action} input: ${issues.map((i) => `${i.field}: ${i.message}`).join('; ')}`,
    { action, issues },
  );
}
