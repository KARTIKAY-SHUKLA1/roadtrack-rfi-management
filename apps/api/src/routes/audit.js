// /api/v1/audit (brief core requirement 8 "Audit trail"; ARCHITECTURE §14,
// §16; DEC-38). Read-only view of the append-only audit_log.
//   GET /audit?entityType&entityId&action&limit&before
// Admins and project managers may browse everything (newest first, paged
// with `before` = the last id seen). Everyone else may read only the
// history of one RFI or risk flag they can see (entityType 'rfi' or
// 'risk_flag' + entityId); anything else is 404, like any out-of-scope data.
import { Router } from 'express';
import { z } from 'zod';
import { ERROR_CODES, ROLES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { parseInput } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { canViewPackage } from '../domain/access.js';

const querySchema = z
  .object({
    entityType: z.string().trim().min(1).max(40).optional(),
    entityId: z.string().trim().min(1).max(100).optional(),
    action: z.string().trim().min(1).max(60).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before: z.coerce.number().int().min(1).optional(),
  })
  .strict();

const notFound = () => new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** May a non-admin, non-PM actor read this entity's history? */
async function canReadEntity(prisma, actor, entityType, entityId) {
  if (!UUID.test(entityId ?? '')) return false;
  const id = entityId.toLowerCase();
  const select = { package: { select: { id: true, contractorCompanyId: true } } };
  let row = null;
  if (entityType === 'rfi') row = await prisma.rfi.findUnique({ where: { id }, select });
  if (entityType === 'risk_flag') row = await prisma.riskFlag.findUnique({ where: { id }, select });
  return row !== null && canViewPackage(actor, row.package);
}

const toEntry = (row) => ({
  id: Number(row.id),
  entityType: row.entityType,
  entityId: row.entityId,
  action: row.action,
  actor: row.actor ? { id: row.actor.id, name: row.actor.name, role: row.actorRole } : null,
  oldValue: row.oldValue,
  newValue: row.newValue,
  reason: row.reason,
  requestId: row.requestId,
  at: row.createdAt.toISOString(),
});

/** @param {{ prisma: object, auth: object }} deps */
export function auditRouter({ prisma, auth }) {
  const router = Router();
  router.use(requireAuth({ auth }));

  router.get('/', async (req, res) => {
    const q = parseInput(querySchema, req.query);
    const { actor } = req.session;
    const browseAll = actor.role === ROLES.ADMIN || actor.role === ROLES.PROJECT_MANAGER;
    if (!browseAll && !(await canReadEntity(prisma, actor, q.entityType, q.entityId))) {
      throw notFound();
    }
    const entityId =
      q.entityId !== undefined && UUID.test(q.entityId) ? q.entityId.toLowerCase() : q.entityId;
    const rows = await prisma.auditLog.findMany({
      where: {
        ...(q.entityType !== undefined && { entityType: q.entityType }),
        ...(entityId !== undefined && { entityId }),
        ...(q.action !== undefined && { action: q.action }),
        ...(q.before !== undefined && { id: { lt: BigInt(q.before) } }),
      },
      include: { actor: { select: { id: true, name: true } } },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
    });
    const page = rows.slice(0, q.limit);
    res.set('Cache-Control', 'no-store').json({
      entries: page.map(toEntry),
      nextBefore: rows.length > q.limit ? Number(page.at(-1).id) : null,
    });
  });

  return router;
}
