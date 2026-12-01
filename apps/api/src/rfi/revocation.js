// Variant B: revocation, the at-risk cascade and its preview (ARCHITECTURE
// §11, BR-50..56; DEC-12, DEC-33). Every decision comes from the pure domain
// (cascade.js revocationImpact); this module checks access, writes what the
// plan describes in one locked transaction, and formats the preview.
//
// Revoking range X of an approved RFI (lab test failed):
//   1. a revocation fact on the RFI's approval segment (never edited),
//   2. the RFI becomes REVOKED, or PARTLY_APPROVED while approval remains,
//   3. a REVOCATION_REWORK draft for exactly X,
//   4. one AT_RISK flag per contiguous piece of X ∩ live range on every live
//      RFI of every layer above,
//   5. the RFI's own flags that no longer cover live work are superseded,
//   6. audit rows for every change.
// Progress drops automatically: it is derived from these facts (coverage.js).
import { randomUUID } from 'node:crypto';
import {
  ERROR_CODES,
  FLAG_RESOLUTION,
  REVOCATION_SOURCE,
  RFI_ACTIONS,
  RFI_STATUS,
  chainageRangeInput,
  formatChainage,
} from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { assertTransition, validateActionPayload } from '../domain/stateMachine.js';
import { checkResolveByRevoke, flagRevocationRanges, revocationImpact } from '../domain/cascade.js';
import { canViewPackage } from '../domain/access.js';
import { formatRfiNumber } from '../domain/revisions.js';
import { runPackageCommand, runSnapshotRead } from '../db/transactions.js';
import { writeAudit } from '../db/audit.js';
import { loadPackageState } from './state.js';
import { staleError } from './stale.js';

const notFound = () => new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
const invalid = (issues) =>
  new AppError(400, ERROR_CODES.VALIDATION, 'The request is not valid.', { issues });

/** { from, to } chainage text -> { start, end }, 400 when malformed. */
export function parseRangeInput({ from, to }) {
  const parsed = chainageRangeInput.safeParse({ from, to });
  if (!parsed.success) {
    throw invalid(
      parsed.error.issues.map((i) => ({ path: i.path.join('.') || 'range', message: i.message })),
    );
  }
  return { start: parsed.data.start, end: parsed.data.end };
}

function domainState(state, asOf) {
  const { layers, segments, revocations, flags, rfis } = state;
  return { layers, asOf, segments, revocations, flags, rfis };
}

const maxRevisionOf = (state, rootId) =>
  Math.max(...state.rfis.filter((r) => r.rootId === rootId).map((r) => r.revision));

/** Role, scope and status of a revoke (the outcome is decided by the plan). */
function assertMayRevoke(rfi, actor, pkg) {
  assertTransition(rfi, RFI_ACTIONS.REVOKE, actor, pkg, { fullyRevoked: false });
}

/**
 * The state after a plan, in memory (the next piece of a multi-piece
 * revocation is planned on it).
 */
function applyPlan(state, plan, { reworkId, flagIds, keepSourceOpen }) {
  const at = plan.revocation.revokedAt;
  const resolutions = new Map(
    plan.flagsToResolve
      .filter((r) => !(keepSourceOpen && r.resolution === FLAG_RESOLUTION.REVOKED))
      .map((r) => [r.flagId, r]),
  );
  const rfis = [
    ...state.rfis.map((r) =>
      r.id === plan.revocation.rfiId ? Object.freeze({ ...r, status: plan.rfiStatusAfter }) : r,
    ),
    Object.freeze({ ...plan.rework, id: reworkId, version: 0 }),
  ];
  return {
    ...state,
    revocations: [...state.revocations, plan.revocation],
    rfis,
    rfiById: new Map(rfis.map((r) => [r.id, r])),
    flags: [
      ...state.flags.map((f) =>
        resolutions.has(f.id)
          ? Object.freeze({ ...f, resolvedAt: at, resolution: resolutions.get(f.id).resolution })
          : f,
      ),
      ...plan.flagsToRaise.map((f, i) => Object.freeze({ ...f, id: flagIds[i] })),
    ],
  };
}

/**
 * Revokes one or more pieces of one approved RFI in the current transaction
 * (DEC-12: several pieces are atomic, share one operation_id, and a source
 * flag is resolved only with the last piece). Returns what was written.
 */
async function revokePieces(tx, ctx, state, input) {
  const { rfi, pieces, source, sourceFlagId, reason, labTestRef } = input;
  const operationId = randomUUID();
  const now = ctx.now;
  let current = state;
  const written = { revocations: [], reworkIds: [], flagIds: [], resolved: [], plans: [] };

  for (const [i, range] of pieces.entries()) {
    const last = i === pieces.length - 1;
    const plan = revocationImpact({
      ...domainState(current, now.getTime()),
      rfiId: rfi.id,
      range,
      revocationId: randomUUID(),
      maxRevisionInTree: maxRevisionOf(current, rfi.rootId),
      source,
      sourceFlagId,
    });
    const reworkId = randomUUID();
    const flagIds = plan.flagsToRaise.map(() => randomUUID());

    // write order follows the insert-time database rules (ARCHITECTURE §5)
    await tx.revocation.create({
      data: {
        id: plan.revocation.id,
        approvalSegmentId: plan.revocation.segmentId,
        operationId,
        packageId: rfi.packageId,
        layerId: rfi.layerId,
        startM: range.start,
        endM: range.end,
        source,
        sourceFlagId: sourceFlagId ?? null,
        reason,
        labTestRef: labTestRef ?? null,
        revokedById: ctx.actor.id,
        revokedAt: now,
      },
    });
    await tx.rfi.create({
      data: {
        id: reworkId,
        packageId: rfi.packageId,
        layerId: plan.rework.layerId,
        serial: plan.rework.serial,
        revision: plan.rework.revision,
        parentRfiId: rfi.id,
        rootRfiId: plan.rework.rootId,
        origin: plan.rework.origin,
        originRevocationId: plan.revocation.id,
        startM: range.start,
        endM: range.end,
        description: current.rowById?.get(rfi.id)?.description ?? '',
        createdById: ctx.actor.id,
        createdAt: now,
        updatedAt: now,
      },
    });
    for (const [j, flag] of plan.flagsToRaise.entries()) {
      await tx.riskFlag.create({
        data: {
          id: flagIds[j],
          rfiId: flag.rfiId,
          revocationId: plan.revocation.id,
          packageId: rfi.packageId,
          layerId: flag.layerId,
          startM: flag.range.start,
          endM: flag.range.end,
          raisedAt: now,
        },
      });
    }
    for (const resolution of plan.flagsToResolve) {
      if (!last && resolution.resolution === FLAG_RESOLUTION.REVOKED) continue;
      await tx.riskFlag.update({
        where: { id: resolution.flagId },
        data: {
          resolvedAt: now,
          resolvedById: ctx.actor.id,
          resolution: resolution.resolution,
          resolutionRevocationId: resolution.resolutionRevocationId ?? null,
          resolutionNote: resolution.resolution === FLAG_RESOLUTION.REVOKED ? reason : null,
        },
      });
      written.resolved.push(resolution);
    }
    written.revocations.push(plan.revocation);
    written.reworkIds.push(reworkId);
    written.flagIds.push(...flagIds);
    written.plans.push(plan);
    current = applyPlan(current, plan, { reworkId, flagIds, keepSourceOpen: !last });
  }
  written.operationId = operationId;
  written.statusAfter = written.plans.at(-1).rfiStatusAfter;
  written.state = current;
  return written;
}

/** Audit rows for a revocation command (RFI, reworks, raised and resolved flags). */
async function auditRevocation(tx, ctx, { rfi, written, reason, labTestRef, action }) {
  const audit = (entry) =>
    writeAudit(tx, { actor: ctx.actor, requestId: ctx.requestId, at: ctx.now, ...entry });
  await audit({
    entityType: 'rfi',
    entityId: rfi.id,
    action,
    oldValue: { status: rfi.status, version: rfi.version },
    newValue: {
      status: written.statusAfter,
      version: rfi.version + 1,
      operationId: written.operationId,
      revoked: written.revocations.map((v) => ({ revocationId: v.id, range: v.range })),
      labTestRef: labTestRef ?? null,
      reworkIds: written.reworkIds,
      flagsRaised: written.flagIds.length,
      flagsResolved: written.resolved.map((r) => ({ flagId: r.flagId, resolution: r.resolution })),
    },
    reason,
  });
  for (const [i, plan] of written.plans.entries()) {
    await audit({
      entityType: 'rfi',
      entityId: written.reworkIds[i],
      action: 'create',
      newValue: {
        status: RFI_STATUS.DRAFT,
        origin: plan.rework.origin,
        parentId: rfi.id,
        revision: plan.rework.revision,
        range: plan.rework.range,
        originRevocationId: plan.revocation.id,
      },
      reason,
    });
  }
  let k = 0;
  for (const plan of written.plans) {
    for (const flag of plan.flagsToRaise) {
      await audit({
        entityType: 'risk_flag',
        entityId: written.flagIds[k++],
        action: 'raise',
        newValue: {
          rfiId: flag.rfiId,
          layerId: flag.layerId,
          range: flag.range,
          revocationId: plan.revocation.id,
        },
        reason,
      });
    }
  }
  for (const r of written.resolved) {
    await audit({
      entityType: 'risk_flag',
      entityId: r.flagId,
      action: r.resolution === FLAG_RESOLUTION.REVOKED ? 'resolve' : 'supersede',
      oldValue: { resolution: null },
      newValue: {
        resolution: r.resolution,
        resolutionRevocationId: r.resolutionRevocationId ?? null,
      },
      reason,
    });
  }
}

async function packageOfRfi(prisma, rfiId) {
  const head = await prisma.rfi.findUnique({ where: { id: rfiId }, select: { packageId: true } });
  if (head === null) throw notFound();
  return head.packageId;
}

function visibleRfi(state, actor, rfiId) {
  const rfi = state.rfiById.get(rfiId);
  if (rfi === undefined || !canViewPackage(actor, state.pkg)) throw notFound();
  return rfi;
}

async function updateRevokedRfi(tx, ctx, rfi, statusAfter) {
  await tx.rfi.update({
    where: { id: rfi.id },
    data: { status: statusAfter, version: { increment: 1 }, updatedAt: ctx.now },
  });
}

/**
 * Revokes range X of an approved RFI after a failed lab test (BR-50).
 * Check order as for every command (DEC-31): visibility, role/scope,
 * expectedVersion, status, input, then the plan's own refusals
 * (INVALID_RANGE / VALIDATION outside the approval, ALREADY_REVOKED).
 * @param {{ rfiId: string, expectedVersion: number,
 *   payload: { from: string, to: string, reason: string, labTestRef: string } }} input
 * @returns {Promise<{ rfiId: string, reworkId: string, flagIds: string[] }>}
 */
export async function revokeRfi(prisma, ctx, { rfiId, expectedVersion, payload }) {
  const packageId = await packageOfRfi(prisma, rfiId);
  return runPackageCommand(
    prisma,
    { packageId, actor: ctx.actor, now: ctx.now, requestId: ctx.requestId },
    async (tx) => {
      const state = await loadPackageState(tx, packageId);
      const rfi = visibleRfi(state, ctx.actor, rfiId);
      try {
        assertMayRevoke(rfi, ctx.actor, state.pkg);
      } catch (err) {
        if (err.code === ERROR_CODES.INVALID_TRANSITION && rfi.version !== expectedVersion) {
          throw await staleError(tx, rfi);
        }
        throw err;
      }
      if (rfi.version !== expectedVersion) throw await staleError(tx, rfi);

      const { from, to, ...rest } = payload ?? {};
      const input = validateActionPayload(RFI_ACTIONS.REVOKE, {
        ...rest,
        ...(from !== undefined || to !== undefined ? { range: parseRangeInput({ from, to }) } : {}),
      });
      const reason = input.reason.trim();
      const labTestRef = input.labTestRef.trim();
      const written = await revokePieces(tx, ctx, state, {
        rfi,
        pieces: [input.range],
        source: REVOCATION_SOURCE.LAB_TEST,
        reason,
        labTestRef,
      });
      await updateRevokedRfi(tx, ctx, rfi, written.statusAfter);
      await auditRevocation(tx, ctx, {
        rfi,
        written,
        reason,
        labTestRef,
        action: RFI_ACTIONS.REVOKE,
      });
      return { rfiId: rfi.id, reworkId: written.reworkIds[0], flagIds: written.flagIds };
    },
  );
}

/**
 * Resolves an open risk flag by REVOKE (BR-54, DEC-12): revokes every
 * approved piece of the flagged RFI under the flag (flag ∩ effective
 * approval: usually one range, two when the approval already has a revoked
 * hole) in ONE transaction, cascading upward; the flag is resolved REVOKED
 * by the last piece. M6b exposes it as POST /risk-flags/:id/revoke.
 * @param {{ flagId: string, expectedVersion: number, reason: string }} input
 *   expectedVersion: version of the flagged RFI
 */
export async function resolveFlagByRevoke(prisma, ctx, { flagId, expectedVersion, reason }) {
  const head = await prisma.riskFlag.findUnique({
    where: { id: flagId },
    select: { packageId: true, rfiId: true },
  });
  if (head === null) throw notFound();
  return runPackageCommand(
    prisma,
    { packageId: head.packageId, actor: ctx.actor, now: ctx.now, requestId: ctx.requestId },
    async (tx) => {
      const state = await loadPackageState(tx, head.packageId);
      const rfi = visibleRfi(state, ctx.actor, head.rfiId);
      assertMayRevoke(rfi, ctx.actor, state.pkg); // engineer on the package, approved RFI
      if (rfi.version !== expectedVersion) throw await staleError(tx, rfi);
      if (typeof reason !== 'string' || reason.trim() === '') {
        throw new AppError(400, ERROR_CODES.REASON_REQUIRED, 'A reason is required.');
      }
      const facts = { ...domainState(state, ctx.now.getTime()), flagId };
      const violations = checkResolveByRevoke(facts);
      if (violations.length > 0) {
        const [first] = violations;
        throw new AppError(
          first.code === ERROR_CODES.INVALID_TRANSITION ? 409 : 400,
          first.code,
          first.message,
        );
      }
      const pieces = flagRevocationRanges(facts);
      const written = await revokePieces(tx, ctx, state, {
        rfi,
        pieces,
        source: REVOCATION_SOURCE.FLAG_RESOLUTION,
        sourceFlagId: flagId,
        reason: reason.trim(),
      });
      await updateRevokedRfi(tx, ctx, rfi, written.statusAfter);
      await auditRevocation(tx, ctx, {
        rfi,
        written,
        reason: reason.trim(),
        action: 'resolveFlagByRevoke',
      });
      return {
        rfiId: rfi.id,
        pieces: pieces.length,
        reworkIds: written.reworkIds,
        flagIds: written.flagIds,
      };
    },
  );
}

// ---------------------------------------------------------------------------
// impact preview (read only)
// ---------------------------------------------------------------------------

const chain = (range) => ({ from: formatChainage(range.start), to: formatChainage(range.end) });

/**
 * What revoking range X would do, without writing anything (§11 "impact
 * preview"): the same plan the command executes.
 * @param {object} prisma
 * @param {object} actor session actor (must be allowed to revoke)
 * @param {{ rfiId: string, from: string, to: string, now: Date }} input
 */
export async function previewRevocation(prisma, actor, { rfiId, from, to, now }) {
  const range = parseRangeInput({ from, to });
  const state = await runSnapshotRead(prisma, async (tx) => {
    const head = await tx.rfi.findUnique({ where: { id: rfiId }, select: { packageId: true } });
    if (head === null) throw notFound();
    return loadPackageState(tx, head.packageId);
  });
  const rfi = visibleRfi(state, actor, rfiId);
  assertMayRevoke(rfi, actor, state.pkg);
  const plan = revocationImpact({
    ...domainState(state, now.getTime()),
    rfiId,
    range,
    revocationId: 'preview',
    maxRevisionInTree: maxRevisionOf(state, rfi.rootId),
  });

  const layerById = new Map(state.layers.map((l) => [l.id, l]));
  const numberOf = (r) =>
    formatRfiNumber({
      packageCode: state.pkg.code,
      layerCode: layerById.get(r.layerId).code,
      serial: r.serial,
      revision: r.revision,
    });
  const describe = (rfiIdOf) => {
    const r = state.rfiById.get(rfiIdOf);
    return {
      id: r.id,
      number: numberOf(r),
      layer: layerById.get(r.layerId).code,
      status: r.status,
    };
  };

  return {
    rfi: describe(rfiId),
    range: { ...range, ...chain(range) },
    statusAfter: plan.rfiStatusAfter,
    fullyRevoked: plan.fullyRevoked,
    rework: {
      number: numberOf(plan.rework),
      range: plan.rework.range,
      ...chain(plan.rework.range),
    },
    flagsToRaise: plan.flagsToRaise.map((f) => ({
      rfi: describe(f.rfiId),
      range: f.range,
      ...chain(f.range),
    })),
    flagsToResolve: plan.flagsToResolve.map((f) => ({
      flagId: f.flagId,
      resolution: f.resolution,
    })),
    affectedDrafts: plan.affectedDrafts.map((d) => ({
      rfi: describe(d.rfiId),
      overlap: d.overlap,
      ...chain(d.overlap),
      message: d.message,
    })),
    kmImpactByLayer: plan.kmImpactByLayer.map((k) => ({
      layer: k.layer,
      certifiedKmBefore: k.certifiedMBefore / 1000,
      certifiedKmAfter: k.certifiedMAfter / 1000,
      deltaKm: k.deltaM / 1000,
    })),
  };
}
