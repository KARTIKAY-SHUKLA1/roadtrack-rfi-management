import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ERROR_CODES, RFI_ACTIONS, RFI_STATUS, ROLES } from '@roadtrack/shared';
import {
  allowedActions,
  assertTransition,
  validateActionPayload,
} from '../../../src/domain/stateMachine.js';
import { DomainError } from '../../../src/domain/errors.js';
import * as domain from '../../../src/domain/index.js';

// ---------------------------------------------------------------------------
// Independent restatement of ARCHITECTURE §7. The tests derive every expected
// outcome from THIS table, not from the implementation's TRANSITIONS.
// ---------------------------------------------------------------------------
const SPEC = {
  create: { from: null, role: 'CONTRACTOR', scope: 'company', to: 'DRAFT' },
  edit: { from: ['DRAFT'], role: 'CONTRACTOR', scope: 'company', to: 'DRAFT' },
  submit: { from: ['DRAFT'], role: 'CONTRACTOR', scope: 'company', to: 'SUBMITTED' },
  schedule: { from: ['SUBMITTED'], role: 'ENGINEER', scope: 'package', to: 'SCHEDULED' },
  inspect: { from: ['SCHEDULED'], role: 'ENGINEER', scope: 'package', to: 'INSPECTED' },
  approve: { from: ['INSPECTED'], role: 'ENGINEER', scope: 'package', to: 'APPROVED' },
  reject: { from: ['INSPECTED'], role: 'ENGINEER', scope: 'package', to: 'REJECTED' },
  partApprove: {
    from: ['INSPECTED'],
    role: 'ENGINEER',
    scope: 'package',
    to: 'PARTLY_APPROVED',
  },
  revise: { from: ['REJECTED'], role: 'CONTRACTOR', scope: 'company', to: 'DRAFT' },
  revoke: {
    from: ['APPROVED', 'PARTLY_APPROVED'],
    role: 'ENGINEER',
    scope: 'package',
    to: { true: 'REVOKED', false: 'PARTLY_APPROVED' },
  },
};

const PKG = Object.freeze({
  id: 1,
  code: 'PKG-1',
  startM: 0,
  endM: 20000,
  contractorCompanyId: 10,
});

const ACTORS = {
  'contractor of the package company': {
    id: 'u1',
    role: 'CONTRACTOR',
    companyId: 10,
    packageIds: [],
  },
  'contractor of another company': { id: 'u2', role: 'CONTRACTOR', companyId: 99, packageIds: [1] },
  'engineer assigned to the package': { id: 'u3', role: 'ENGINEER', packageIds: [1, 2] },
  'engineer of another package': { id: 'u4', role: 'ENGINEER', packageIds: [2] },
  'project manager': { id: 'u5', role: 'PROJECT_MANAGER', companyId: 10, packageIds: [1] },
  admin: { id: 'u6', role: 'ADMIN', companyId: 10, packageIds: [1] },
};

const rfiIn = (status, overrides = {}) => ({
  id: 'rfi-1',
  packageId: 1,
  layerId: 3,
  serial: 42,
  revision: 0,
  parentId: null,
  rootId: 'rfi-1',
  origin: 'NEW',
  status,
  range: Object.freeze({ start: 10000, end: 10500 }),
  companyId: 10,
  version: 3,
  ...overrides,
});

function inScope(scope, actor, pkg) {
  return scope === 'company'
    ? actor.companyId === pkg.contractorCompanyId
    : actor.packageIds.includes(pkg.id);
}

/** Expected outcome: { code } when refused, { to } when allowed. */
function expected(status, action, actor, pkg = PKG, fullyRevoked = true) {
  const s = SPEC[action];
  if (actor.role !== s.role) return { code: 'FORBIDDEN_ROLE' };
  if (!inScope(s.scope, actor, pkg)) return { code: 'FORBIDDEN_SCOPE' };
  if (s.from && !s.from.includes(status)) return { code: 'INVALID_TRANSITION' };
  return { to: action === 'revoke' ? s.to[String(fullyRevoked)] : s.to };
}

function outcomeOf(fn) {
  try {
    return { to: fn() };
  } catch (err) {
    if (!(err instanceof DomainError)) throw err;
    return { code: err.code };
  }
}

function errorOf(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected an error');
}

const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

const STATUSES = Object.values(RFI_STATUS);
const ACTIONS = Object.values(RFI_ACTIONS);
const EXISTING_RFI_ACTIONS = ACTIONS.filter((a) => a !== 'create');

describe('the specification covers exactly the shared actions', () => {
  it('restates every RFI action from §7', () => {
    expect(Object.keys(SPEC).sort()).toEqual([...ACTIONS].sort());
  });
});

// ---------------------------------------------------------------------------
// Full matrix: every status x action x actor
// ---------------------------------------------------------------------------
describe('assertTransition: every status x action x actor', () => {
  const rows = [];
  for (const status of STATUSES) {
    for (const action of EXISTING_RFI_ACTIONS) {
      for (const [who, actor] of Object.entries(ACTORS)) {
        rows.push([status, action, who, actor, expected(status, action, actor)]);
      }
    }
  }

  it.each(rows)('%s + %s by %s', (status, action, _who, actor, want) => {
    const got = outcomeOf(() =>
      assertTransition(rfiIn(status), action, actor, PKG, { fullyRevoked: true }),
    );
    expect(got).toEqual(want);
  });
});

describe('assertTransition: create (no existing RFI)', () => {
  it.each(Object.entries(ACTORS))('create by %s', (_who, actor) => {
    const got = outcomeOf(() => assertTransition(null, 'create', actor, PKG));
    expect(got).toEqual(expected(null, 'create', actor));
  });

  it('accepts undefined as "no RFI"', () => {
    expect(
      assertTransition(undefined, 'create', ACTORS['contractor of the package company'], PKG),
    ).toBe('DRAFT');
  });
});

describe('the documented happy path', () => {
  const contractor = ACTORS['contractor of the package company'];
  const engineer = ACTORS['engineer assigned to the package'];

  it.each([
    ['DRAFT', 'edit', contractor, 'DRAFT'],
    ['DRAFT', 'submit', contractor, 'SUBMITTED'],
    ['SUBMITTED', 'schedule', engineer, 'SCHEDULED'],
    ['SCHEDULED', 'inspect', engineer, 'INSPECTED'],
    ['INSPECTED', 'approve', engineer, 'APPROVED'],
    ['INSPECTED', 'reject', engineer, 'REJECTED'],
    ['INSPECTED', 'partApprove', engineer, 'PARTLY_APPROVED'],
    ['REJECTED', 'revise', contractor, 'DRAFT'],
  ])('%s --%s--> %s', (from, action, actor, to) => {
    expect(assertTransition(rfiIn(from), action, actor, PKG)).toBe(to);
  });

  it.each([
    ['APPROVED', true, 'REVOKED'],
    ['APPROVED', false, 'PARTLY_APPROVED'],
    ['PARTLY_APPROVED', true, 'REVOKED'],
    ['PARTLY_APPROVED', false, 'PARTLY_APPROVED'],
  ])('revoke from %s with fullyRevoked=%s gives %s (Variant B)', (from, fullyRevoked, to) => {
    expect(assertTransition(rfiIn(from), 'revoke', engineer, PKG, { fullyRevoked })).toBe(to);
  });

  it('REVOKED is final: no actor has any action on it', () => {
    for (const actor of Object.values(ACTORS)) {
      expect(allowedActions(rfiIn('REVOKED'), actor, PKG)).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// Roles and scope
// ---------------------------------------------------------------------------
describe('roles and scope', () => {
  it("a contractor cannot act on another company's RFI (FORBIDDEN_SCOPE)", () => {
    const err = errorOf(() =>
      assertTransition(rfiIn('DRAFT'), 'submit', ACTORS['contractor of another company'], PKG),
    );
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(ERROR_CODES.FORBIDDEN_SCOPE);
    expect(err.message).toBe('This package belongs to another contractor company');
  });

  it('an engineer cannot act outside the assigned packages (FORBIDDEN_SCOPE)', () => {
    const err = errorOf(() =>
      assertTransition(rfiIn('INSPECTED'), 'approve', ACTORS['engineer of another package'], PKG),
    );
    expect(err.code).toBe(ERROR_CODES.FORBIDDEN_SCOPE);
    expect(err.message).toBe('You are not assigned to package PKG-1');
  });

  it('checks scope before status, so outsiders learn nothing about the status', () => {
    for (const status of STATUSES) {
      const err = errorOf(() =>
        assertTransition(rfiIn(status), 'approve', ACTORS['engineer of another package'], PKG),
      );
      expect(err.code).toBe(ERROR_CODES.FORBIDDEN_SCOPE);
      expect(err.message).not.toContain(status);
    }
  });

  it('refuses the wrong role with a clear message (FORBIDDEN_ROLE)', () => {
    const err = errorOf(() =>
      assertTransition(
        rfiIn('INSPECTED'),
        'approve',
        ACTORS['contractor of the package company'],
        PKG,
      ),
    );
    expect(err.code).toBe(ERROR_CODES.FORBIDDEN_ROLE);
    expect(err.message).toBe('Only an engineer can approve an RFI');
    expect(err.details).toEqual({
      action: 'approve',
      role: 'CONTRACTOR',
      requiredRole: 'ENGINEER',
    });
  });

  it('an engineer cannot raise RFIs', () => {
    const err = errorOf(() =>
      assertTransition(null, 'create', ACTORS['engineer assigned to the package'], PKG),
    );
    expect(err.message).toBe('Only a contractor can create an RFI');
  });

  it.each([['project manager'], ['admin']])(
    'a %s has no RFI actions in any status, even with matching company and package',
    (who) => {
      const actor = ACTORS[who];
      expect(allowedActions(null, actor, PKG)).toEqual([]);
      for (const status of STATUSES) {
        expect(allowedActions(rfiIn(status), actor, PKG)).toEqual([]);
        for (const action of EXISTING_RFI_ACTIONS) {
          expect(outcomeOf(() => assertTransition(rfiIn(status), action, actor, PKG)).code).toBe(
            'FORBIDDEN_ROLE',
          );
        }
      }
    },
  );

  it('engineer scope does not depend on company, and contractor scope does not depend on packageIds', () => {
    const engineerWithCompany = { id: 'e', role: 'ENGINEER', companyId: 99, packageIds: [1] };
    expect(assertTransition(rfiIn('SUBMITTED'), 'schedule', engineerWithCompany, PKG)).toBe(
      'SCHEDULED',
    );
    const contractorWithoutPackages = {
      id: 'c',
      role: 'CONTRACTOR',
      companyId: 10,
      packageIds: [],
    };
    expect(assertTransition(rfiIn('DRAFT'), 'submit', contractorWithoutPackages, PKG)).toBe(
      'SUBMITTED',
    );
  });
});

describe('invalid transitions', () => {
  it('names the current status and the required one', () => {
    const err = errorOf(() =>
      assertTransition(
        rfiIn('SUBMITTED'),
        'approve',
        ACTORS['engineer assigned to the package'],
        PKG,
      ),
    );
    expect(err.code).toBe(ERROR_CODES.INVALID_TRANSITION);
    expect(err.message).toBe(
      'Cannot approve an RFI in status SUBMITTED; approve requires status INSPECTED',
    );
    expect(err.details).toEqual({
      action: 'approve',
      status: 'SUBMITTED',
      allowedFrom: ['INSPECTED'],
    });
  });

  it('lists both source statuses for revoke', () => {
    const err = errorOf(() =>
      assertTransition(
        rfiIn('INSPECTED'),
        'revoke',
        ACTORS['engineer assigned to the package'],
        PKG,
        {
          fullyRevoked: true,
        },
      ),
    );
    expect(err.message).toBe(
      'Cannot revoke an RFI in status INSPECTED; revoke requires status APPROVED or PARTLY_APPROVED',
    );
  });

  it('a rejected RFI can only be revised, never resubmitted in place', () => {
    const contractor = ACTORS['contractor of the package company'];
    expect(allowedActions(rfiIn('REJECTED'), contractor, PKG)).toEqual(['revise']);
    expect(
      outcomeOf(() => assertTransition(rfiIn('REJECTED'), 'submit', contractor, PKG)).code,
    ).toBe('INVALID_TRANSITION');
  });
});

// ---------------------------------------------------------------------------
// Malformed inputs
// ---------------------------------------------------------------------------
describe('malformed inputs are VALIDATION errors', () => {
  const engineer = ACTORS['engineer assigned to the package'];
  const contractor = ACTORS['contractor of the package company'];

  it.each([
    [
      'an unknown action',
      () => assertTransition(rfiIn('INSPECTED'), 'close', engineer, PKG),
      /Unknown action "close"/,
    ],
    [
      'a lower-case status-like action',
      () => assertTransition(rfiIn('INSPECTED'), 'APPROVE', engineer, PKG),
      /Unknown action/,
    ],
    [
      'an unknown status',
      () => assertTransition(rfiIn('CLOSED'), 'approve', engineer, PKG),
      /Unknown RFI status "CLOSED"/,
    ],
    [
      'a missing RFI',
      () => assertTransition(null, 'approve', engineer, PKG),
      /approve requires an RFI/,
    ],
    [
      'an RFI passed to create',
      () => assertTransition(rfiIn('DRAFT'), 'create', contractor, PKG),
      /create does not take an existing RFI/,
    ],
    [
      'a missing actor',
      () => assertTransition(rfiIn('INSPECTED'), 'approve', undefined, PKG),
      /An actor is required/,
    ],
    [
      'an unknown role',
      () =>
        assertTransition(rfiIn('INSPECTED'), 'approve', { ...engineer, role: 'SUPERUSER' }, PKG),
      /Unknown role "SUPERUSER"/,
    ],
    [
      'actor without packageIds',
      () => assertTransition(rfiIn('INSPECTED'), 'approve', { id: 'x', role: 'ENGINEER' }, PKG),
      /packageIds/,
    ],
    [
      'invalid packageIds',
      () =>
        assertTransition(rfiIn('INSPECTED'), 'approve', { ...engineer, packageIds: ['1'] }, PKG),
      /packageIds/,
    ],
    [
      'invalid companyId',
      () => assertTransition(rfiIn('DRAFT'), 'submit', { ...contractor, companyId: 0 }, PKG),
      /companyId/,
    ],
    [
      'a contractor without a company',
      () =>
        assertTransition(
          rfiIn('DRAFT'),
          'submit',
          { id: 'c', role: 'CONTRACTOR', packageIds: [] },
          PKG,
        ),
      /must belong to a company/,
    ],
    [
      'a missing package',
      () => assertTransition(rfiIn('INSPECTED'), 'approve', engineer, null),
      /A package is required/,
    ],
    [
      'a package without an id',
      () => assertTransition(rfiIn('INSPECTED'), 'approve', engineer, { contractorCompanyId: 10 }),
      /Package id/,
    ],
    [
      'a package without a contractor company',
      () => assertTransition(rfiIn('INSPECTED'), 'approve', engineer, { id: 1 }),
      /contractorCompanyId/,
    ],
    [
      'an RFI from another package',
      () => assertTransition(rfiIn('INSPECTED', { packageId: 2 }), 'approve', engineer, PKG),
      /does not belong to the given package/,
    ],
    [
      'an RFI whose company differs from the package contractor',
      () => assertTransition(rfiIn('DRAFT', { companyId: 99 }), 'submit', contractor, PKG),
      /company does not match/,
    ],
    [
      'revoke without the outcome',
      () => assertTransition(rfiIn('APPROVED'), 'revoke', engineer, PKG),
      /fullyRevoked/,
    ],
    [
      'revoke with a non-boolean outcome',
      () => assertTransition(rfiIn('APPROVED'), 'revoke', engineer, PKG, { fullyRevoked: 'yes' }),
      /fullyRevoked/,
    ],
  ])('%s', (_label, fn, message) => {
    const err = errorOf(fn);
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(ERROR_CODES.VALIDATION);
    expect(err.message).toMatch(message);
  });

  it('allowedActions validates its inputs too', () => {
    expect(errorOf(() => allowedActions(rfiIn('DRAFT'), null, PKG)).code).toBe('VALIDATION');
    expect(errorOf(() => allowedActions(rfiIn('DRAFT'), contractor, {})).code).toBe('VALIDATION');
    expect(errorOf(() => allowedActions(rfiIn('NOPE'), contractor, PKG)).code).toBe('VALIDATION');
    expect(
      errorOf(() => allowedActions(rfiIn('DRAFT', { packageId: 9 }), contractor, PKG)).code,
    ).toBe('VALIDATION');
  });
});

// ---------------------------------------------------------------------------
// allowedActions
// ---------------------------------------------------------------------------
describe('allowedActions', () => {
  const rows = [];
  for (const status of STATUSES) {
    for (const [who, actor] of Object.entries(ACTORS)) {
      const want = EXISTING_RFI_ACTIONS.filter((a) => expected(status, a, actor).to !== undefined);
      rows.push([status, who, actor, want]);
    }
  }

  it.each(rows)('status %s for %s -> %j', (status, _who, actor, want) => {
    expect(allowedActions(rfiIn(status), actor, PKG)).toEqual(want);
  });

  it('offers only create when there is no RFI, and only to the package contractor', () => {
    expect(allowedActions(null, ACTORS['contractor of the package company'], PKG)).toEqual([
      'create',
    ]);
    expect(allowedActions(null, ACTORS['contractor of another company'], PKG)).toEqual([]);
    expect(allowedActions(null, ACTORS['engineer assigned to the package'], PKG)).toEqual([]);
  });

  it('never offers create for an existing RFI', () => {
    for (const status of STATUSES) {
      for (const actor of Object.values(ACTORS)) {
        expect(allowedActions(rfiIn(status), actor, PKG)).not.toContain('create');
      }
    }
  });

  it('returns a frozen list', () => {
    expect(
      Object.isFrozen(
        allowedActions(rfiIn('INSPECTED'), ACTORS['engineer assigned to the package'], PKG),
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Consistency between allowedActions and assertTransition (property)
// ---------------------------------------------------------------------------
describe('allowedActions and assertTransition agree (property)', () => {
  const actorArb = fc
    .record({
      role: fc.constantFrom(...Object.values(ROLES)),
      companyId: fc.constantFrom(10, 11, 12),
      packageIds: fc.subarray([1, 2, 3]),
    })
    .map((a) => ({ id: 'u', ...a }));
  const pkgArb = fc.record({
    id: fc.constantFrom(1, 2, 3),
    code: fc.constant('PKG'),
    startM: fc.constant(0),
    endM: fc.constant(20000),
    contractorCompanyId: fc.constantFrom(10, 11),
  });

  it('an action is offered exactly when assertTransition accepts it', () => {
    fc.assert(
      fc.property(
        actorArb,
        pkgArb,
        fc.option(fc.constantFrom(...STATUSES), { nil: null }),
        fc.boolean(),
        (actor, pkg, status, fullyRevoked) => {
          const rfi =
            status === null
              ? null
              : rfiIn(status, { packageId: pkg.id, companyId: pkg.contractorCompanyId });
          deepFreeze([actor, pkg, rfi]);
          const offered = allowedActions(rfi, actor, pkg);
          const candidates = rfi === null ? ['create'] : EXISTING_RFI_ACTIONS;
          for (const action of candidates) {
            const result = outcomeOf(() =>
              assertTransition(rfi, action, actor, pkg, { fullyRevoked }),
            );
            expect(offered.includes(action)).toBe(result.to !== undefined);
            expect(result).toEqual(expected(status, action, actor, pkg, fullyRevoked));
          }
        },
      ),
      { numRuns: 1000 },
    );
  });
});

describe('purity', () => {
  it('never mutates the RFI, actor or package (inputs deep-frozen; snapshot unchanged)', () => {
    const rfi = rfiIn('INSPECTED');
    const actor = { ...ACTORS['engineer assigned to the package'], packageIds: [1, 2] };
    const pkg = { ...PKG };
    const snapshot = JSON.stringify([rfi, actor, pkg]);
    deepFreeze([rfi, actor, pkg]);
    for (const action of EXISTING_RFI_ACTIONS) {
      outcomeOf(() => assertTransition(rfi, action, actor, pkg, { fullyRevoked: false }));
    }
    allowedActions(rfi, actor, pkg);
    expect(JSON.stringify([rfi, actor, pkg])).toBe(snapshot);
  });

  it('is deterministic', () => {
    const args = [rfiIn('INSPECTED'), ACTORS['engineer assigned to the package'], PKG];
    expect(allowedActions(...args)).toEqual(allowedActions(...args));
  });
});

// ---------------------------------------------------------------------------
// Action payloads
// ---------------------------------------------------------------------------
describe('validateActionPayload: valid input', () => {
  it.each([
    ['schedule', { scheduledFor: 1767225600000 }],
    ['schedule', { scheduledFor: 0 }],
    ['inspect', { inspectionNotes: 'Compaction looks uniform; levels within tolerance.' }],
    ['reject', { reason: 'Thickness below specification' }],
    [
      'partApprove',
      { approvedRange: { start: 10000, end: 10300 }, reason: 'Rest fails density test' },
    ],
    [
      'revoke',
      {
        range: { start: 10100, end: 10300 },
        reason: 'CBR test failed',
        labTestRef: 'LAB/2026/118',
      },
    ],
  ])('%s accepts %j', (action, payload) => {
    expect(validateActionPayload(action, payload)).toEqual(payload);
  });

  it.each(['create', 'edit', 'submit', 'approve', 'revise'])(
    '%s takes no action input (omitted or {})',
    (action) => {
      expect(validateActionPayload(action)).toEqual({});
      expect(validateActionPayload(action, {})).toEqual({});
    },
  );

  it('returns frozen results with frozen ranges, without mutating the input', () => {
    const input = deepFreeze({ approvedRange: { start: 10000, end: 10300 }, reason: 'r' });
    const out = validateActionPayload('partApprove', input);
    expect(Object.isFrozen(out)).toBe(true);
    expect(Object.isFrozen(out.approvedRange)).toBe(true);
    expect(out).not.toBe(input);
  });

  it('keeps text exactly as given', () => {
    expect(validateActionPayload('reject', { reason: '  Edge damaged  ' }).reason).toBe(
      '  Edge damaged  ',
    );
  });
});

describe('validateActionPayload: invalid input', () => {
  function codeAndFields(action, payload) {
    const err = errorOf(() => validateActionPayload(action, payload));
    expect(err).toBeInstanceOf(DomainError);
    return { code: err.code, fields: err.details.issues.map((i) => i.field).sort() };
  }

  it.each([
    ['reject', {}, 'REASON_REQUIRED', ['reason']],
    ['reject', { reason: '' }, 'REASON_REQUIRED', ['reason']],
    ['reject', { reason: '   ' }, 'REASON_REQUIRED', ['reason']],
    ['reject', { reason: 42 }, 'REASON_REQUIRED', ['reason']],
    ['partApprove', { approvedRange: { start: 0, end: 10 } }, 'REASON_REQUIRED', ['reason']],
    ['revoke', { range: { start: 0, end: 10 }, labTestRef: 'L1' }, 'REASON_REQUIRED', ['reason']],
    ['revoke', { range: { start: 0, end: 10 }, reason: 'r' }, 'LAB_REF_REQUIRED', ['labTestRef']],
    [
      'revoke',
      { range: { start: 0, end: 10 }, reason: 'r', labTestRef: ' ' },
      'LAB_REF_REQUIRED',
      ['labTestRef'],
    ],
    ['revoke', { range: { start: 0, end: 10 } }, 'VALIDATION', ['labTestRef', 'reason']],
    ['revoke', { reason: 'r', labTestRef: 'L1' }, 'VALIDATION', ['range']],
    [
      'revoke',
      { range: { start: 10, end: 10 }, reason: 'r', labTestRef: 'L1' },
      'VALIDATION',
      ['range.end'],
    ],
    ['partApprove', { reason: 'r' }, 'VALIDATION', ['approvedRange']],
    [
      'partApprove',
      { approvedRange: { start: 5, end: 1 }, reason: 'r' },
      'VALIDATION',
      ['approvedRange.end'],
    ],
    [
      'partApprove',
      { approvedRange: { start: 0, end: 10, status: 'APPROVED' }, reason: 'r' },
      'VALIDATION',
      ['approvedRange'],
    ],
    ['schedule', {}, 'VALIDATION', ['scheduledFor']],
    ['schedule', { scheduledFor: '2026-12-01' }, 'VALIDATION', ['scheduledFor']],
    ['schedule', { scheduledFor: new Date(0) }, 'VALIDATION', ['scheduledFor']],
    ['schedule', { scheduledFor: 1.5 }, 'VALIDATION', ['scheduledFor']],
    ['schedule', { scheduledFor: -1 }, 'VALIDATION', ['scheduledFor']],
    ['schedule', { scheduledFor: Number.NaN }, 'VALIDATION', ['scheduledFor']],
    ['inspect', {}, 'VALIDATION', ['inspectionNotes']],
    ['inspect', { inspectionNotes: '' }, 'VALIDATION', ['inspectionNotes']],
    ['approve', { reason: 'not needed' }, 'VALIDATION', ['(payload)']],
    ['submit', { status: 'APPROVED' }, 'VALIDATION', ['(payload)']],
    ['reject', { reason: 'r', approvedBy: 'u3' }, 'VALIDATION', ['(payload)']],
  ])('%s with %j -> %s on %j', (action, payload, code, fields) => {
    expect(codeAndFields(action, payload)).toEqual({ code, fields });
  });

  it.each([null, 'reason', 42, ['reason']])('rejects a non-object payload %j', (payload) => {
    expect(codeAndFields('reject', payload).code).toBe('VALIDATION');
  });

  it('rejects an unknown action', () => {
    const err = errorOf(() => validateActionPayload('close', {}));
    expect(err.code).toBe('VALIDATION');
    expect(err.message).toBe('Unknown action "close"');
  });

  it('writes a readable message naming every field', () => {
    const err = errorOf(() => validateActionPayload('revoke', { range: { start: 0, end: 10 } }));
    expect(err.message).toMatch(/^Invalid revoke input: /);
    expect(err.message).toMatch(/reason: reason is required/);
    expect(err.message).toMatch(/labTestRef: labTestRef is required/);
  });
});

describe('advertised actions succeed with a valid payload', () => {
  const VALID = {
    create: {},
    edit: {},
    submit: {},
    schedule: { scheduledFor: 1767225600000 },
    inspect: { inspectionNotes: 'ok' },
    approve: {},
    reject: { reason: 'r' },
    partApprove: { approvedRange: { start: 10000, end: 10300 }, reason: 'r' },
    revise: {},
    revoke: { range: { start: 10000, end: 10100 }, reason: 'r', labTestRef: 'L1' },
  };

  it('has a valid payload for every action', () => {
    expect(Object.keys(VALID).sort()).toEqual([...ACTIONS].sort());
  });

  it('for every status and actor, each offered action validates and transitions', () => {
    for (const status of [null, ...STATUSES]) {
      for (const actor of Object.values(ACTORS)) {
        const rfi = status === null ? null : rfiIn(status);
        for (const action of allowedActions(rfi, actor, PKG)) {
          expect(() => validateActionPayload(action, VALID[action])).not.toThrow();
          expect(() =>
            assertTransition(rfi, action, actor, PKG, { fullyRevoked: false }),
          ).not.toThrow();
        }
      }
    }
  });
});

describe('scope message for a package without a code', () => {
  it('names the package by its id', () => {
    const pkg = { id: 7, contractorCompanyId: 10 };
    const err = errorOf(() =>
      assertTransition(
        rfiIn('INSPECTED', { packageId: 7 }),
        'approve',
        ACTORS['engineer of another package'],
        pkg,
      ),
    );
    expect(err.code).toBe('FORBIDDEN_SCOPE');
    expect(err.message).toBe('You are not assigned to package 7');
  });
});

describe('domain entry point', () => {
  it('re-exports the state machine', () => {
    expect(domain.assertTransition).toBe(assertTransition);
    expect(domain.allowedActions).toBe(allowedActions);
    expect(domain.validateActionPayload).toBe(validateActionPayload);
    expect(domain.TRANSITIONS.approve).toEqual({
      from: ['INSPECTED'],
      role: 'ENGINEER',
      scope: 'ASSIGNED_PACKAGE',
      to: 'APPROVED',
    });
  });
});
