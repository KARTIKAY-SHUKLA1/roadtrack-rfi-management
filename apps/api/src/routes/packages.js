// /api/v1/packages: read-only, scoped (ARCHITECTURE §15, §16, BR-61).
//   GET /      the packages the signed-in user may see
//   GET /:id   one package; 404 when it does not exist OR is out of scope
//   GET /:id/progress?asOf=  approved / at-risk / certified km per layer
//              (km done = certified), as of now or a past ISO date-time
// Visibility comes from domain/access.js (canViewPackage); the role and
// scope come from the session, never from the request.
import { Router } from 'express';
import { z } from 'zod';
import { ERROR_CODES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { parseInput } from '../lib/validate.js';
import { canViewPackage } from '../domain/access.js';
import { requireAuth } from '../middleware/auth.js';
import { scopeFilter } from '../auth/scope.js';
import { packageProgress } from '../rfi/progress.js';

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

const toBody = ({ contractorCompanyId: _omit, ...pkg }) => pkg;

const progressQuery = z
  .object({
    asOf: z.iso.datetime({ offset: true, error: 'asOf must be an ISO 8601 date-time' }).optional(),
  })
  .strict();

/** @param {{ prisma: object, auth: object, clock?: () => Date }} deps */
export function packagesRouter({ prisma, auth, clock = auth.now }) {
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

  router.get('/:id/progress', async (req, res) => {
    const { id } = parseInput(idSchema, req.params);
    const { asOf } = parseInput(progressQuery, req.query);
    const result = await packageProgress(prisma, id, asOf === undefined ? clock() : new Date(asOf));
    if (result === null || !canViewPackage(req.session.actor, result.pkg)) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
    }
    res.set('Cache-Control', 'no-store');
    res.json({
      packageId: result.pkg.id,
      packageCode: result.pkg.code,
      asOf: result.asOf,
      layers: result.layers,
    });
  });

  return router;
}
