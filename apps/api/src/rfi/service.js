// RFI commands (ARCHITECTURE §7, §8, §9, §13; M4): create and edit a draft,
// submit, schedule, inspect, approve, reject and revise. HTTP-free: the routes
// and the seed call these functions.
//
// Every command runs in runPackageCommand (package lock, command context for
// the status-history trigger) and re-reads the package's facts under the
// lock. Checks run in this order:
//   1. the RFI / package exists and the actor may see it     else 404
//   2. role and scope (state machine)                       else 403 / 404
//   3. expectedVersion                                      else 409 STALE_RFI
//   4. status (state machine)                               else 409 INVALID_TRANSITION
//   5. action input                                         else 400
//   6. business rules (layer, overlap, risk, ranges)        else 409 / 422
// then the writes: the RFI (version + 1), facts, audit row.
import { randomUUID } from 'node:crypto';
import {
  ERROR_CODES,
  chainageRangeInput,
  FLAG_RESOLUTION,
  RFI_ACTIONS,
  RFI_ORIGIN,
  RFI_STATUS,
  contains,
  intersect,
} from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { statusFor } from '../lib/httpStatus.js';
import { assertTransition, validateActionPayload } from '../domain/stateMachine.js';
import { RULESETS, rangeInsidePackage, runRules } from '../domain/rules/index.js';
import { planRevisionChildren, validatePartialApproval } from '../domain/revisions.js';
import { supersededFlags } from '../domain/cascade.js';
import { canViewPackage } from '../domain/access.js';
import { formatStretches } from '../domain/rules/pipeline.js';
import { runPackageCommand } from '../db/transactions.js';
import { writeAudit } from '../db/audit.js';
import { loadPackageState } from './state.js';
import { staleError } from './stale.js';

const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * API input -> domain input. scheduledFor arrives as an ISO 8601 date-time
 * with an offset (never a bare number) and becomes epoch milliseconds.
 * Runs after the role, version and status checks (DEC-31 check order).
 */
function toDomainPayload(action, payload) {
  if (action !== RFI_ACTIONS.SCHEDULE || payload === null || typeof payload !== 'object') {
    return payload;
  }
  const { scheduledFor } = payload;
  if (scheduledFor === undefined) return payload; // validateActionPayload reports it
  const at =
    typeof scheduledFor === 'string' && ISO_DATETIME.test(scheduledFor)
      ? Date.parse(scheduledFor)
      : NaN;
  if (Number.isNaN(at)) {
    throw new AppError(400, ERROR_CODES.VALIDATION, 'The request is not valid.', {
      issues: [
        {
          path: 'scheduledFor',
          message:
            'scheduledFor must be an ISO 8601 date-time with an offset, e.g. 2026-12-03T10:30:00+05:30',
        },
      ],
    });
  }
  return { ...payload, scheduledFor: at };
}

const notFound = () => new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');

/** Throws the first business-rule violation (all of them in details). */
function enforce(violations) {
  if (violations.length === 0) return;
  const [first] = violations;
  throw new AppError(
    statusFor(first.code),
    first.code,
    violations.map((v) => v.message).join('. '),
    {
      violations: violations.map((v) => ({ code: v.code, message: v.message, details: v.details })),
    },
  );
}

/** The rule context of the pipeline (rules/pipeline.js) for one range. */
function ruleContext(state, { layerId, range, rfiId, asOf }) {
  const { pkg, layers, segments, revocations, flags, rfis } = state;
  return { pkg, layers, layerId, range, rfiId, asOf, segments, revocations, flags, rfis };
}

function commandContext(ctx, packageId) {
  return { packageId, actor: ctx.actor, now: ctx.now, requestId: ctx.requestId };
}

/** Looks up the (immutable) package of an RFI before taking the lock. */
async function packageOfRfi(prisma, rfiId) {
  const head = await prisma.rfi.findUnique({ where: { id: rfiId }, select: { packageId: true } });
  if (head === null) throw notFound();
  return head.packageId;
}

/** The RFI under the lock, with visibility checked. */
function visibleRfi(state, actor, rfiId) {
  const rfi = state.rfiById.get(rfiId);
  if (rfi === undefined || !canViewPackage(actor, state.pkg)) throw notFound();
  return rfi;
}

/**
 * Role and scope, then version, then status: a second engineer acting on an
 * RFI another engineer has just changed gets STALE_RFI (who, what, when)
 * rather than a bare "invalid transition".
 */
async function checkActionAllowed(tx, { rfi, action, actor, pkg, expectedVersion }) {
  let next;
  try {
    next = assertTransition(rfi, action, actor, pkg);
  } catch (err) {
    if (err.code === ERROR_CODES.INVALID_TRANSITION && rfi.version !== expectedVersion) {
      throw await staleError(tx, rfi);
    }
    throw err;
  }
  if (rfi.version !== expectedVersion) throw await staleError(tx, rfi);
  return next;
}

function auditRfi(tx, ctx, { rfiId, action, oldValue, newValue, reason }) {
  return writeAudit(tx, {
    entityType: 'rfi',
    entityId: rfiId,
    action,
    actor: ctx.actor,
    oldValue,
    newValue,
    reason,
    requestId: ctx.requestId,
    at: ctx.now,
  });
}

/** Next serial of a (package, layer), allocated under the package lock. */
async function allocateSerial(tx, packageId, layerId) {
  const [row] = await tx.$queryRaw`
    INSERT INTO rfi_counter (package_id, layer_id, next_serial) VALUES (${packageId}::int, ${layerId}::int, 2)
    ON CONFLICT (package_id, layer_id) DO UPDATE SET next_serial = rfi_counter.next_serial + 1
    RETURNING next_serial - 1 AS serial`;
  return Number(row.serial);
}

// ---------------------------------------------------------------------------
// create and edit (DRAFT)
// ---------------------------------------------------------------------------

/**
 * Creates a DRAFT RFI (revision 0) for a package, layer and range.
 * @param {object} prisma
 * @param {{ actor: object, now: Date, requestId?: string }} ctx actor: the session actor
 * @param {{ packageId: number, layerId: number, range: {start:number,end:number}, description?: string }} input
 * @returns {Promise<string>} the new RFI id
 */
export async function createRfi(prisma, ctx, input) {
  return runPackageCommand(prisma, commandContext(ctx, input.packageId), async (tx) => {
    const state = await loadPackageState(tx, input.packageId);
    if (state.pkg === null || !canViewPackage(ctx.actor, state.pkg)) throw notFound();
    assertTransition(null, RFI_ACTIONS.CREATE, ctx.actor, state.pkg);
    if (!state.layers.some((l) => l.id === input.layerId)) {
      throw new AppError(400, ERROR_CODES.VALIDATION, 'Unknown layer.', { layerId: input.layerId });
    }
    enforce(rangeInsidePackage(ruleContext(state, { ...input, asOf: ctx.now.getTime() })));

    const id = randomUUID();
    const serial = await allocateSerial(tx, input.packageId, input.layerId);
    const row = await tx.rfi.create({
      data: {
        id,
        packageId: input.packageId,
        layerId: input.layerId,
        serial,
        revision: 0,
        rootRfiId: id,
        origin: RFI_ORIGIN.NEW,
        startM: input.range.start,
        endM: input.range.end,
        description: input.description ?? '',
        createdById: ctx.actor.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      },
    });
    await auditRfi(tx, ctx, {
      rfiId: id,
      action: 'create',
      newValue: {
        status: row.status,
        layerId: row.layerId,
        serial,
        revision: 0,
        range: input.range,
        description: row.description,
      },
    });
    return id;
  });
}

/** For a revision draft: where its range may lie (BR-22, DEC-13). */
function checkRevisionRange(state, rfi, range) {
  if (rfi.parentId === null) return;
  const parent = state.rfiById.get(rfi.parentId);
  if (!contains(parent.range, range)) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION,
      `A revision must stay within its parent's range ${formatStretches([parent.range])}`,
    );
  }
  if (rfi.origin === RFI_ORIGIN.PARTIAL_LEFTOVER) {
    const segment = state.segments.find((s) => s.rfiId === parent.id);
    const overlap = segment ? intersect([range], [segment.range]) : [];
    if (overlap.length) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION,
        `A leftover revision cannot cover the approved part ${formatStretches(overlap)}`,
      );
    }
  }
  if (rfi.origin === RFI_ORIGIN.REVOCATION_REWORK) {
    const revocation = state.revocations.find((v) => v.id === rfi.originRevocationId);
    if (!contains(revocation.range, range)) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION,
        `A rework revision must stay within the revoked range ${formatStretches([revocation.range])}`,
      );
    }
  }
}

/**
 * Edits a DRAFT: its range and/or description (BR-11).
 * @param {{ rfiId: string, expectedVersion: number, range?: object, description?: string }} input
 */
export async function editRfi(prisma, ctx, input) {
  const packageId = await packageOfRfi(prisma, input.rfiId);
  return runPackageCommand(prisma, commandContext(ctx, packageId), async (tx) => {
    const state = await loadPackageState(tx, packageId);
    const rfi = visibleRfi(state, ctx.actor, input.rfiId);
    await checkActionAllowed(tx, {
      rfi,
      action: RFI_ACTIONS.EDIT,
      actor: ctx.actor,
      pkg: state.pkg,
      expectedVersion: input.expectedVersion,
    });
    const row = state.rowById.get(rfi.id);
    const data = { version: { increment: 1 }, updatedAt: ctx.now };
    const oldValue = {};
    const newValue = {};
    if (input.range !== undefined) {
      enforce(
        rangeInsidePackage(
          ruleContext(state, {
            layerId: rfi.layerId,
            range: input.range,
            rfiId: rfi.id,
            asOf: ctx.now.getTime(),
          }),
        ),
      );
      checkRevisionRange(state, rfi, input.range);
      data.startM = input.range.start;
      data.endM = input.range.end;
      oldValue.range = rfi.range;
      newValue.range = input.range;
    }
    if (input.description !== undefined) {
      data.description = input.description;
      oldValue.description = row.description;
      newValue.description = input.description;
    }
    await tx.rfi.update({ where: { id: rfi.id }, data });
    await auditRfi(tx, ctx, {
      rfiId: rfi.id,
      action: 'edit',
      oldValue: { ...oldValue, version: rfi.version },
      newValue: { ...newValue, version: rfi.version + 1 },
    });
    return rfi.id;
  });
}

// ---------------------------------------------------------------------------
// workflow actions on one RFI
// ---------------------------------------------------------------------------

const ACTIONS = new Set([
  RFI_ACTIONS.SUBMIT,
  RFI_ACTIONS.SCHEDULE,
  RFI_ACTIONS.INSPECT,
  RFI_ACTIONS.APPROVE,
  RFI_ACTIONS.REJECT,
]);

/** Column changes and rule set per action. */
function actionWrites(action, { input, ctx }) {
  const by = ctx.actor.id;
  switch (action) {
    case RFI_ACTIONS.SUBMIT:
      return { submittedAt: ctx.now };
    case RFI_ACTIONS.SCHEDULE:
      return { scheduledFor: new Date(input.scheduledFor), scheduledById: by };
    case RFI_ACTIONS.INSPECT:
      return {
        inspectedAt: ctx.now,
        inspectedById: by,
        inspectionNotes: input.inspectionNotes.trim(),
      };
    case RFI_ACTIONS.APPROVE:
      return { decidedAt: ctx.now, decidedById: by };
    default: // reject
      return { decidedAt: ctx.now, decidedById: by, decisionReason: input.reason.trim() };
  }
}

const RULES_FOR = {
  [RFI_ACTIONS.SUBMIT]: RULESETS.submit,
  [RFI_ACTIONS.APPROVE]: RULESETS.approve,
};

/**
 * Supersedes open flags of the RFI that no longer cover live work (BR-55),
 * e.g. after a rejection. Returns the superseded flag ids.
 */
async function supersedeFlags(tx, ctx, state, rfiId, statusAfter, extraSegments = []) {
  const after = {
    layers: state.layers,
    asOf: ctx.now.getTime(),
    segments: [...state.segments, ...extraSegments],
    revocations: state.revocations,
    flags: state.flags,
    rfis: state.rfis.map((r) => (r.id === rfiId ? { ...r, status: statusAfter } : r)),
  };
  const ids = supersededFlags(after).filter(
    (id) => state.flags.find((f) => f.id === id).rfiId === rfiId,
  );
  for (const id of ids) {
    await tx.riskFlag.update({
      where: { id },
      data: {
        resolvedAt: ctx.now,
        resolution: FLAG_RESOLUTION.SUPERSEDED,
        resolvedById: ctx.actor.id,
      },
    });
    await writeAudit(tx, {
      entityType: 'risk_flag',
      entityId: id,
      action: 'supersede',
      actor: ctx.actor,
      oldValue: { resolution: null },
      newValue: { resolution: FLAG_RESOLUTION.SUPERSEDED },
      reason: `RFI ${statusAfter.toLowerCase()}`,
      requestId: ctx.requestId,
      at: ctx.now,
    });
  }
  return ids;
}

/**
 * submit | schedule | inspect | approve | reject.
 * @param {{ rfiId: string, action: string, expectedVersion: number, payload?: object }} input
 *   payload: the API action input (scheduledFor as an ISO 8601 date-time,
 *   inspectionNotes, reason)
 */
export async function performAction(prisma, ctx, { rfiId, action, expectedVersion, payload }) {
  if (!ACTIONS.has(action)) throw new TypeError(`performAction: unsupported action ${action}`);
  const packageId = await packageOfRfi(prisma, rfiId);
  return runPackageCommand(prisma, commandContext(ctx, packageId), async (tx) => {
    const state = await loadPackageState(tx, packageId);
    const rfi = visibleRfi(state, ctx.actor, rfiId);
    const statusAfter = await checkActionAllowed(tx, {
      rfi,
      action,
      actor: ctx.actor,
      pkg: state.pkg,
      expectedVersion,
    });
    const input = validateActionPayload(action, toDomainPayload(action, payload ?? {}));
    const rules = RULES_FOR[action];
    if (rules) {
      enforce(
        runRules(
          rules,
          ruleContext(state, {
            layerId: rfi.layerId,
            range: rfi.range,
            rfiId: rfi.id,
            asOf: ctx.now.getTime(),
          }),
        ),
      );
    }

    const writes = actionWrites(action, { input, ctx });
    await tx.rfi.update({
      where: { id: rfi.id },
      data: { ...writes, status: statusAfter, version: { increment: 1 }, updatedAt: ctx.now },
    });
    if (action === RFI_ACTIONS.APPROVE) {
      await tx.approvalSegment.create({
        data: {
          rfiId: rfi.id,
          packageId,
          layerId: rfi.layerId,
          startM: rfi.range.start,
          endM: rfi.range.end,
          approvedById: ctx.actor.id,
          approvedAt: ctx.now,
        },
      });
    }
    const superseded =
      statusAfter === RFI_STATUS.REJECTED
        ? await supersedeFlags(tx, ctx, state, rfi.id, statusAfter)
        : [];
    await auditRfi(tx, ctx, {
      rfiId: rfi.id,
      action,
      oldValue: { status: rfi.status, version: rfi.version },
      newValue: {
        status: statusAfter,
        version: rfi.version + 1,
        ...(input.scheduledFor !== undefined && {
          scheduledFor: new Date(input.scheduledFor).toISOString(),
        }),
        ...(input.inspectionNotes !== undefined && { inspectionNotes: writes.inspectionNotes }),
        ...(action === RFI_ACTIONS.APPROVE && { approvedRange: rfi.range }),
        ...(superseded.length > 0 && { supersededFlags: superseded }),
      },
      reason: writes.decisionReason,
    });
    return rfi.id;
  });
}

/**
 * Revises a REJECTED RFI: a new DRAFT revision of the same number with the
 * parent's range (BR-20, BR-21), at most one per rejection (DB11).
 * @returns {Promise<string>} the new revision's id
 */
export async function reviseRfi(prisma, ctx, { rfiId, expectedVersion }) {
  const packageId = await packageOfRfi(prisma, rfiId);
  return runPackageCommand(prisma, commandContext(ctx, packageId), async (tx) => {
    const state = await loadPackageState(tx, packageId);
    const parent = visibleRfi(state, ctx.actor, rfiId);
    await checkActionAllowed(tx, {
      rfi: parent,
      action: RFI_ACTIONS.REVISE,
      actor: ctx.actor,
      pkg: state.pkg,
      expectedVersion,
    });
    const existing = state.rfis.find(
      (r) => r.parentId === parent.id && r.origin === RFI_ORIGIN.REJECTION_REVISION,
    );
    if (existing) {
      throw new AppError(
        409,
        ERROR_CODES.INVALID_TRANSITION,
        `This rejected RFI was already revised (R${existing.revision}).`,
        {
          revisionId: existing.id,
        },
      );
    }
    const maxRevisionInTree = Math.max(
      ...state.rfis.filter((r) => r.rootId === parent.rootId).map((r) => r.revision),
    );
    const [plan] = planRevisionChildren({
      parent,
      origin: RFI_ORIGIN.REJECTION_REVISION,
      maxRevisionInTree,
    });
    const id = randomUUID();
    await tx.rfi.create({
      data: {
        id,
        packageId,
        layerId: plan.layerId,
        serial: plan.serial,
        revision: plan.revision,
        parentRfiId: parent.id,
        rootRfiId: plan.rootId,
        origin: plan.origin,
        startM: plan.range.start,
        endM: plan.range.end,
        description: state.rowById.get(parent.id).description,
        createdById: ctx.actor.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      },
    });
    await auditRfi(tx, ctx, {
      rfiId: id,
      action: 'revise',
      newValue: {
        status: RFI_STATUS.DRAFT,
        parentId: parent.id,
        revision: plan.revision,
        range: plan.range,
      },
    });
    return id;
  });
}

// ---------------------------------------------------------------------------
// partial approval (M5)
// ---------------------------------------------------------------------------

/** API input { from, to, reason } (chainage text) -> domain { approvedRange, reason }. */
function toPartialPayload(payload) {
  const { from, to, ...rest } = payload ?? {};
  if (from === undefined && to === undefined) return rest; // validateActionPayload reports it
  const parsed = chainageRangeInput.safeParse({ from, to });
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION, 'The request is not valid.', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return { ...rest, approvedRange: { start: parsed.data.start, end: parsed.data.end } };
}

/**
 * Approves one contiguous proper part of an INSPECTED RFI (§8, BR-32): the
 * RFI becomes PARTLY_APPROVED with an approval segment for exactly that
 * part, and every leftover piece (one for a prefix or suffix, two for a
 * middle part) becomes a new DRAFT revision of the same number for the
 * contractor to correct (brief: "the rejected part becomes a new revision").
 * Open flags that only covered leftover metres are superseded (BR-55).
 *
 * @param {{ rfiId: string, expectedVersion: number, payload: { from: string, to: string, reason: string } }} input
 * @returns {Promise<{ rfiId: string, leftoverIds: string[] }>}
 */
export async function partApproveRfi(prisma, ctx, { rfiId, expectedVersion, payload }) {
  const packageId = await packageOfRfi(prisma, rfiId);
  return runPackageCommand(prisma, commandContext(ctx, packageId), async (tx) => {
    const state = await loadPackageState(tx, packageId);
    const rfi = visibleRfi(state, ctx.actor, rfiId);
    const statusAfter = await checkActionAllowed(tx, {
      rfi,
      action: RFI_ACTIONS.PART_APPROVE,
      actor: ctx.actor,
      pkg: state.pkg,
      expectedVersion,
    });
    const input = validateActionPayload(RFI_ACTIONS.PART_APPROVE, toPartialPayload(payload));
    validatePartialApproval(rfi.range, input.approvedRange); // proper sub-range, else 400
    enforce(
      runRules(
        RULESETS.partialApprove,
        ruleContext(state, {
          layerId: rfi.layerId,
          range: input.approvedRange,
          rfiId: rfi.id,
          asOf: ctx.now.getTime(),
        }),
      ),
    );

    const reason = input.reason.trim();
    // Write order matters for the insert-time database rules (ARCHITECTURE §5):
    // parent status and approval segment first, then the leftovers.
    await tx.rfi.update({
      where: { id: rfi.id },
      data: {
        status: statusAfter,
        decidedAt: ctx.now,
        decidedById: ctx.actor.id,
        decisionReason: reason,
        version: { increment: 1 },
        updatedAt: ctx.now,
      },
    });
    const segment = await tx.approvalSegment.create({
      data: {
        rfiId: rfi.id,
        packageId,
        layerId: rfi.layerId,
        startM: input.approvedRange.start,
        endM: input.approvedRange.end,
        approvedById: ctx.actor.id,
        approvedAt: ctx.now,
      },
    });

    const maxRevisionInTree = Math.max(
      ...state.rfis.filter((r) => r.rootId === rfi.rootId).map((r) => r.revision),
    );
    const plans = planRevisionChildren({
      parent: rfi,
      origin: RFI_ORIGIN.PARTIAL_LEFTOVER,
      approvedRange: input.approvedRange,
      maxRevisionInTree,
    });
    const description = state.rowById.get(rfi.id).description;
    const leftoverIds = [];
    for (const plan of plans) {
      const id = randomUUID();
      await tx.rfi.create({
        data: {
          id,
          packageId,
          layerId: plan.layerId,
          serial: plan.serial,
          revision: plan.revision,
          parentRfiId: rfi.id,
          rootRfiId: plan.rootId,
          origin: plan.origin,
          startM: plan.range.start,
          endM: plan.range.end,
          description,
          createdById: ctx.actor.id,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        },
      });
      await auditRfi(tx, ctx, {
        rfiId: id,
        action: 'create',
        newValue: {
          status: RFI_STATUS.DRAFT,
          origin: plan.origin,
          parentId: rfi.id,
          revision: plan.revision,
          range: plan.range,
        },
        reason,
      });
      leftoverIds.push(id);
    }

    const superseded = await supersedeFlags(tx, ctx, state, rfi.id, statusAfter, [
      {
        id: segment.id,
        rfiId: rfi.id,
        layerId: rfi.layerId,
        range: input.approvedRange,
        approvedAt: ctx.now.getTime(),
      },
    ]);
    await auditRfi(tx, ctx, {
      rfiId: rfi.id,
      action: RFI_ACTIONS.PART_APPROVE,
      oldValue: { status: rfi.status, version: rfi.version, range: rfi.range },
      newValue: {
        status: statusAfter,
        version: rfi.version + 1,
        approvedRange: input.approvedRange,
        leftovers: plans.map((p, i) => ({
          id: leftoverIds[i],
          revision: p.revision,
          range: p.range,
        })),
        ...(superseded.length > 0 && { supersededFlags: superseded }),
      },
      reason,
    });
    return { rfiId: rfi.id, leftoverIds };
  });
}
