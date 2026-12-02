// RFI read models (ARCHITECTURE §16): the list and the detail returned by
// the API. Visibility uses domain/access.js; out-of-scope RFIs are 404.
// The detail includes allowedActions from the state machine, so the UI only
// offers what the server would accept (§18).
import { ERROR_CODES, RFI_ACTIONS, RFI_ORIGIN, formatChainage } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { allowedActions } from '../domain/stateMachine.js';
import { canViewPackage } from '../domain/access.js';
import { formatRfiNumber } from '../domain/revisions.js';
import { toDomainPackage, toDomainRfi } from './state.js';
import { scopeFilter } from '../auth/scope.js';
import { listFlags } from './flags.js';

const iso = (date) => (date === null || date === undefined ? null : date.toISOString());
const person = (user) => (user ? { id: user.id, name: user.name } : null);

const SUMMARY_INCLUDE = Object.freeze({
  package: { select: { id: true, code: true, contractorCompanyId: true } },
  layer: { select: { id: true, code: true, name: true, sequence: true } },
});

/** The compact form used in lists and revision trees. */
export function toSummary(row) {
  return {
    id: row.id,
    number: formatRfiNumber({
      packageCode: row.package.code,
      layerCode: row.layer.code,
      serial: row.serial,
      revision: row.revision,
    }),
    packageId: row.packageId,
    packageCode: row.package.code,
    layer: { id: row.layer.id, code: row.layer.code, name: row.layer.name },
    serial: row.serial,
    revision: row.revision,
    origin: row.origin,
    status: row.status,
    range: { start: row.startM, end: row.endM },
    chainage: { from: formatChainage(row.startM), to: formatChainage(row.endM) },
    lengthM: row.endM - row.startM,
    version: row.version,
    updatedAt: iso(row.updatedAt),
  };
}

const notFound = () => new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');

/**
 * The state machine's actions, minus those a data rule already rules out:
 * a rejection is revised at most once (DB11), so revise disappears once its
 * revision exists. The UI must never offer what the server would refuse.
 */
function actionsNow(row, tree, actor, pkg) {
  const actions = allowedActions(toDomainRfi(row, pkg.contractorCompanyId), actor, pkg);
  const revised = tree.some(
    (r) => r.parentRfiId === row.id && r.origin === RFI_ORIGIN.REJECTION_REVISION,
  );
  return revised ? Object.freeze(actions.filter((a) => a !== RFI_ACTIONS.REVISE)) : actions;
}

/**
 * One RFI with its approval, revision tree, status timeline and the actions
 * the actor may take now.
 * @param {object} prisma
 * @param {object} actor the session actor
 * @param {string} rfiId
 */
export async function getRfiDetail(prisma, actor, rfiId) {
  const row = await prisma.rfi.findUnique({
    where: { id: rfiId },
    include: {
      ...SUMMARY_INCLUDE,
      createdBy: { select: { id: true, name: true } },
      scheduledBy: { select: { id: true, name: true } },
      inspectedBy: { select: { id: true, name: true } },
      decidedBy: { select: { id: true, name: true } },
      segment: { include: { approvedBy: { select: { id: true, name: true } } } },
      statusHistory: {
        orderBy: { id: 'asc' },
        include: { changedBy: { select: { id: true, name: true } } },
      },
    },
  });
  if (row === null) throw notFound();
  const pkgRow = await prisma.package.findUnique({ where: { id: row.packageId } });
  const pkg = toDomainPackage(pkgRow);
  if (!canViewPackage(actor, pkg)) throw notFound();

  const tree = await prisma.rfi.findMany({
    where: { rootRfiId: row.rootRfiId },
    include: SUMMARY_INCLUDE,
    orderBy: { revision: 'asc' },
  });

  return {
    ...toSummary(row),
    description: row.description,
    parentId: row.parentRfiId,
    rootId: row.rootRfiId,
    originRevocationId: row.originRevocationId,
    createdBy: person(row.createdBy),
    createdAt: iso(row.createdAt),
    submittedAt: iso(row.submittedAt),
    scheduledFor: iso(row.scheduledFor),
    scheduledBy: person(row.scheduledBy),
    inspectedAt: iso(row.inspectedAt),
    inspectedBy: person(row.inspectedBy),
    inspectionNotes: row.inspectionNotes,
    decidedAt: iso(row.decidedAt),
    decidedBy: person(row.decidedBy),
    decisionReason: row.decisionReason,
    approval: row.segment
      ? {
          range: { start: row.segment.startM, end: row.segment.endM },
          chainage: {
            from: formatChainage(row.segment.startM),
            to: formatChainage(row.segment.endM),
          },
          approvedBy: person(row.segment.approvedBy),
          approvedAt: iso(row.segment.approvedAt),
        }
      : null,
    revisions: tree.map(toSummary),
    timeline: row.statusHistory.map((h) => ({
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      at: iso(h.changedAt),
      by: person(h.changedBy),
    })),
    flags: await listFlags(prisma, actor, { rfiId: row.id }),
    allowedActions: actionsNow(row, tree, actor, pkg),
  };
}

export const LIST_LIMIT = 500;

/**
 * RFIs the actor may see, by package, layer order and chainage, optionally filtered.
 * @param {{ packageId?: number, layerId?: number, status?: string, range?: {start:number,end:number} }} filters
 *   range: RFIs overlapping [start, end)
 */
export async function listRfis(prisma, actor, filters = {}) {
  const where = { package: scopeFilter(actor) };
  if (filters.packageId !== undefined) where.packageId = filters.packageId;
  if (filters.layerId !== undefined) where.layerId = filters.layerId;
  if (filters.status !== undefined) where.status = filters.status;
  if (filters.range !== undefined) {
    // half-open overlap: start < filter.end AND end > filter.start
    where.startM = { lt: filters.range.end };
    where.endM = { gt: filters.range.start };
  }
  const rows = await prisma.rfi.findMany({
    where,
    include: SUMMARY_INCLUDE,
    orderBy: [
      { packageId: 'asc' },
      { layer: { sequence: 'asc' } },
      { startM: 'asc' },
      { serial: 'asc' },
      { revision: 'asc' },
    ],
    take: LIST_LIMIT + 1,
  });
  const visible = rows
    .filter((r) => canViewPackage(actor, r.package)) // defence in depth: SQL filter = domain rule
    .slice(0, LIST_LIMIT);
  return { rfis: visible.map(toSummary), truncated: rows.length > LIST_LIMIT };
}
