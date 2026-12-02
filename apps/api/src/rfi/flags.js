// Ending risk flags (Variant B recovery; ARCHITECTURE §11, BR-53..56;
// DEC-34). Ways a flag ends:
//   CLEARED     an engineer on the package, with a note, once the DIRECTLY
//               lower layer is certified again over the flag's live part
//               (domain checkClearFlag); re-approval never clears by itself
//   REVOKED     resolveFlagByRevoke (rfi/revocation.js, DEC-12)
//   SUPERSEDED  automatic, inside reject / partial approval / revoke
// Flags are read with the same package scope as everything else.
import { ERROR_CODES, FLAG_RESOLUTION, ROLES, formatChainage } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { statusFor } from '../lib/httpStatus.js';
import { checkClearFlag } from '../domain/cascade.js';
import { canViewPackage, isAssignedTo } from '../domain/access.js';
import { formatRfiNumber } from '../domain/revisions.js';
import { runPackageCommand } from '../db/transactions.js';
import { writeAudit } from '../db/audit.js';
import { scopeFilter } from '../auth/scope.js';
import { loadPackageState } from './state.js';

const notFound = () => new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');

async function packageOfFlag(prisma, flagId) {
  const head = await prisma.riskFlag.findUnique({
    where: { id: flagId },
    select: { packageId: true },
  });
  if (head === null) throw notFound();
  return head.packageId;
}

/**
 * Clears an open flag (BR-53). Refusals: 404 out of scope; 403 for anyone
 * but an engineer assigned to the package; 409 when the flag is already
 * resolved; 400 without a note; 422 CLEAR_GUARD naming the stretches where
 * the lower layer is not approved or still at risk.
 * @param {{ flagId: string, note: string }} input
 */
export async function clearFlag(prisma, ctx, { flagId, note }) {
  const packageId = await packageOfFlag(prisma, flagId);
  return runPackageCommand(
    prisma,
    { packageId, actor: ctx.actor, now: ctx.now, requestId: ctx.requestId },
    async (tx) => {
      const state = await loadPackageState(tx, packageId);
      if (!canViewPackage(ctx.actor, state.pkg)) throw notFound();
      if (ctx.actor.role !== ROLES.ENGINEER || !isAssignedTo(ctx.actor, state.pkg)) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN_ROLE,
          'Only an engineer assigned to the package can clear a risk flag.',
        );
      }
      const flag = state.flags.find((f) => f.id === flagId);
      if (flag.resolvedAt !== undefined) {
        throw new AppError(
          409,
          ERROR_CODES.INVALID_TRANSITION,
          `This risk flag was already ${flag.resolution.toLowerCase()}.`,
        );
      }
      const text = typeof note === 'string' ? note.trim() : '';
      const { layers, segments, revocations, flags, rfis } = state;
      const violations = checkClearFlag({
        layers,
        asOf: ctx.now.getTime(),
        segments,
        revocations,
        flags,
        rfis,
        flagId,
        note: text,
      });
      if (violations.length > 0) {
        // the guard (422) wins over a missing note (400); every problem is listed
        const guard = violations.find((v) => v.code === ERROR_CODES.CLEAR_GUARD);
        throw new AppError(
          guard ? statusFor(ERROR_CODES.CLEAR_GUARD) : 400,
          guard ? ERROR_CODES.CLEAR_GUARD : ERROR_CODES.VALIDATION,
          violations.map((v) => v.message).join('. '),
          {
            violations: violations.map((v) => ({
              code: v.code,
              message: v.message,
              details: v.details,
            })),
          },
        );
      }
      await tx.riskFlag.update({
        where: { id: flagId },
        data: {
          resolvedAt: ctx.now,
          resolvedById: ctx.actor.id,
          resolution: FLAG_RESOLUTION.CLEARED,
          resolutionNote: text,
        },
      });
      await writeAudit(tx, {
        entityType: 'risk_flag',
        entityId: flagId,
        action: 'clear',
        actor: ctx.actor,
        oldValue: { resolution: null },
        newValue: { resolution: FLAG_RESOLUTION.CLEARED, rfiId: flag.rfiId, range: flag.range },
        reason: text,
        requestId: ctx.requestId,
        at: ctx.now,
      });
      return flagId;
    },
  );
}

const FLAG_INCLUDE = Object.freeze({
  layer: { select: { id: true, code: true } },
  package: { select: { id: true, code: true, contractorCompanyId: true } },
  rfi: {
    select: { id: true, serial: true, revision: true, status: true, version: true, layerId: true },
  },
  revocation: {
    select: {
      id: true,
      startM: true,
      endM: true,
      layer: { select: { code: true } },
      reason: true,
      labTestRef: true,
      revokedAt: true,
    },
  },
  resolvedBy: { select: { id: true, name: true } },
});

const iso = (d) => (d ? d.toISOString() : null);

/** The API form of a flag row (with FLAG_INCLUDE). */
export function toFlagView(row) {
  return {
    id: row.id,
    open: row.resolvedAt === null,
    packageId: row.packageId,
    layer: row.layer.code,
    rfi: {
      id: row.rfi.id,
      number: formatRfiNumber({
        packageCode: row.package.code,
        layerCode: row.layer.code,
        serial: row.rfi.serial,
        revision: row.rfi.revision,
      }),
      status: row.rfi.status,
      version: row.rfi.version,
    },
    range: { start: row.startM, end: row.endM },
    chainage: { from: formatChainage(row.startM), to: formatChainage(row.endM) },
    cause: {
      revocationId: row.revocation.id,
      layer: row.revocation.layer.code,
      range: { start: row.revocation.startM, end: row.revocation.endM },
      reason: row.revocation.reason,
      labTestRef: row.revocation.labTestRef,
      revokedAt: iso(row.revocation.revokedAt),
    },
    raisedAt: iso(row.raisedAt),
    resolvedAt: iso(row.resolvedAt),
    resolution: row.resolution,
    resolutionNote: row.resolutionNote,
    resolvedBy: row.resolvedBy ? { id: row.resolvedBy.id, name: row.resolvedBy.name } : null,
  };
}

/**
 * Flags the actor may see.
 * @param {{ packageId?: number, rfiId?: string, open?: boolean }} filters
 */
export async function listFlags(prisma, actor, filters = {}) {
  const where = { package: scopeFilter(actor) };
  if (filters.packageId !== undefined) where.packageId = filters.packageId;
  if (filters.rfiId !== undefined) where.rfiId = filters.rfiId;
  if (filters.open === true) where.resolvedAt = null;
  if (filters.open === false) where.resolvedAt = { not: null };
  const rows = await prisma.riskFlag.findMany({
    where,
    include: FLAG_INCLUDE,
    orderBy: [
      { packageId: 'asc' },
      { layer: { sequence: 'asc' } },
      { startM: 'asc' },
      { raisedAt: 'asc' },
    ],
    take: 1000,
  });
  return rows.filter((r) => canViewPackage(actor, r.package)).map(toFlagView);
}

/** One flag, 404 when missing or out of scope. */
export async function getFlag(prisma, actor, flagId) {
  const row = await prisma.riskFlag.findUnique({ where: { id: flagId }, include: FLAG_INCLUDE });
  if (row === null || !canViewPackage(actor, row.package)) throw notFound();
  return toFlagView(row);
}
