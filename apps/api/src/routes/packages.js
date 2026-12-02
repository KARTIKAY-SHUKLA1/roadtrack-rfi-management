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
import {
  isMonth,
  plannedVsActual,
  plansOf,
  stripView,
  stuckReport,
  uploadPlan,
} from '../rfi/reports.js';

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

  const asOfOf = (req) => {
    const { asOf } = parseInput(progressQuery, req.query);
    return asOf === undefined ? clock() : new Date(asOf);
  };
  const noStore = (res) => res.set('Cache-Control', 'no-store');

  // strip view (chainage x layers, coloured); click a stretch: GET /rfis?packageId&layerId&from&to
  router.get('/:id/strip', async (req, res) => {
    const { id } = parseInput(idSchema, req.params);
    noStore(res).json({ strip: await stripView(prisma, req.session.actor, id, asOfOf(req)) });
  });

  router.get('/:id/planned-vs-actual', async (req, res) => {
    const { id } = parseInput(idSchema, req.params);
    noStore(res).json(await plannedVsActual(prisma, req.session.actor, id, asOfOf(req)));
  });

  router.get('/:id/stuck', async (req, res) => {
    const { id } = parseInput(idSchema, req.params);
    noStore(res).json(await stuckReport(prisma, req.session.actor, id, asOfOf(req)));
  });

  router.get('/:id/plans', async (req, res) => {
    const { id } = parseInput(idSchema, req.params);
    res.json(await plansOf(prisma, req.session.actor, id));
  });

  const planSchema = z
    .object({
      entries: z
        .array(
          z
            .object({
              layer: z.string().min(1).max(40),
              month: z.string().refine(isMonth, 'month must be YYYY-MM'),
              plannedKm: z
                .number()
                .min(0)
                .max(20)
                .refine(
                  (v) =>
                    Number.isInteger(Math.round(v * 1000)) &&
                    Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6,
                  'plannedKm has at most 3 decimals (whole metres)',
                ),
            })
            .strict(),
        )
        .min(1)
        .max(1000),
    })
    .strict();

  router.post('/:id/plans', async (req, res) => {
    const { id } = parseInput(idSchema, req.params);
    const body = parseInput(planSchema, req.body);
    await uploadPlan(
      prisma,
      { actor: req.session.actor, now: clock(), requestId: req.id },
      id,
      body,
    );
    res.status(201).json(await plansOf(prisma, req.session.actor, id));
  });

  return router;
}
