// /api/v1/packages: read-only, scoped (ARCHITECTURE §15, §16, BR-61).
//   GET /      the packages the signed-in user may see
//   GET /:id   one package; 404 when it does not exist OR is out of scope
// Visibility comes from domain/access.js (canViewPackage); the role and
// scope come from the session, never from the request.
import { Router } from 'express';
import { z } from 'zod';
import { ERROR_CODES, ROLES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { parseInput } from '../lib/validate.js';
import { canViewPackage } from '../domain/access.js';
import { requireAuth } from '../middleware/auth.js';

const PACKAGE_FIELDS = Object.freeze({
  id: true,
  code: true,
  name: true,
  startM: true,
  endM: true,
  contractorCompanyId: true,
  project: { select: { id: true, code: true, name: true } },
  contractorCompany: { select: { id: true, name: true } },
});

const idSchema = z.object({ id: z.coerce.number().int().min(1).max(2_147_483_647) }).strict();

/** Prisma filter equivalent to canViewPackage, so lists are scoped in SQL. */
function scopeFilter(actor) {
  if (actor.role === ROLES.CONTRACTOR) return { contractorCompanyId: actor.companyId ?? -1 };
  if (actor.role === ROLES.ENGINEER) return { id: { in: [...actor.packageIds] } };
  return {}; // project manager, admin: every package
}

const toBody = ({ contractorCompanyId: _omit, ...pkg }) => pkg;

/** @param {{ prisma: object, auth: object }} deps */
export function packagesRouter({ prisma, auth }) {
  const router = Router();
  router.use(requireAuth({ auth }));

  router.get('/', async (req, res) => {
    const packages = await prisma.package.findMany({
      where: scopeFilter(req.session.actor),
      select: PACKAGE_FIELDS,
      orderBy: { code: 'asc' },
    });
    // Defence in depth: the SQL filter and the domain rule must agree.
    const visible = packages.filter((pkg) => canViewPackage(req.session.actor, pkg));
    res.json({ packages: visible.map(toBody) });
  });

  router.get('/:id', async (req, res) => {
    const { id } = parseInput(idSchema, req.params);
    const pkg = await prisma.package.findUnique({ where: { id }, select: PACKAGE_FIELDS });
    if (pkg === null || !canViewPackage(req.session.actor, pkg)) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
    }
    res.json({ package: toBody(pkg) });
  });

  return router;
}
