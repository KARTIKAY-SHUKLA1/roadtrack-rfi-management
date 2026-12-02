// /api/v1/admin (role ADMIN; DEC-30, DEC-35, DEC-36)
//   users:     GET /users, POST /users, PATCH /users/:id
//   companies: GET /companies, POST /companies
//   projects:  GET /projects, POST /projects
//   packages:  GET /packages, POST /packages, PUT /packages/:id/engineers
//   layers:    GET /layers, POST /layers, PUT /layers/order (frozen once RFIs exist)
//   clock:     GET /clock, POST /clock (development clock, C10) — only when a
//              development clock exists, i.e. never in production (BR-63)
import { Router } from 'express';
import { z } from 'zod';
import { ERROR_CODES, ROLES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { parseInput } from '../lib/validate.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { writeAudit } from '../db/audit.js';
import {
  addLayer,
  createCompany,
  createPackage,
  createProject,
  createUser,
  listCompanies,
  listLayers,
  listPackages,
  listProjects,
  listUsers,
  reorderLayers,
  setPackageEngineers,
  updateUser,
} from '../admin/service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = z
  .string()
  .regex(UUID, 'must be an id')
  .transform((s) => s.toLowerCase());
const intId = z.coerce.number().int().min(1).max(2_147_483_647);
const text = (max) => z.string().trim().min(1, 'is required').max(max);
const role = z.enum(Object.values(ROLES));
const password = z.string().min(10, 'must be at least 10 characters').max(200);

const userCreate = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .pipe(z.email({ error: 'must be an e-mail address' })),
    name: text(120),
    role,
    companyId: z.number().int().min(1).nullable().optional(),
    password,
  })
  .strict();
const userUpdate = z
  .object({
    name: text(120).optional(),
    role: role.optional(),
    companyId: z.number().int().min(1).nullable().optional(),
    isActive: z.boolean().optional(),
    password: password.optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { error: 'nothing to change' });
const companyCreate = z
  .object({ name: text(120), kind: z.enum(['CONTRACTOR', 'CLIENT']) })
  .strict();
const projectCreate = z.object({ code: text(40), name: text(120) }).strict();
const packageCreate = z
  .object({
    code: text(40),
    name: text(120),
    projectId: z.number().int().min(1),
    contractorCompanyId: z.number().int().min(1),
  })
  .strict();
const engineersSet = z.object({ userIds: z.array(uuid).max(200) }).strict();
const layerCreate = z.object({ code: text(40), name: text(80) }).strict();
const layerOrder = z.object({ layerIds: z.array(z.number().int().min(1)).min(1).max(50) }).strict();
const clockSet = z
  .object({
    now: z.iso.datetime({ offset: true, error: 'now must be an ISO 8601 date-time' }).optional(),
    advanceHours: z
      .number()
      .positive()
      .max(24 * 366)
      .optional(),
  })
  .strict()
  .refine((b) => (b.now === undefined) !== (b.advanceHours === undefined), {
    error: 'give exactly one of now or advanceHours',
  });

/** @param {{ prisma: object, auth: object, clock: () => Date, devClock?: object }} deps */
export function adminRouter({ prisma, auth, clock, devClock }) {
  const router = Router();
  router.use(requireAuth({ auth }), requireRole(ROLES.ADMIN), (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const ctx = (req) => ({ actor: req.session.actor, now: clock(), requestId: req.id });
  const params = (req) => parseInput(z.object({ id: intId }).strict(), req.params).id;

  router.get('/users', async (_req, res) => res.json({ users: await listUsers(prisma) }));
  router.post('/users', async (req, res) => {
    const user = await createUser(prisma, ctx(req), parseInput(userCreate, req.body));
    res.status(201).json({ user });
  });
  router.patch('/users/:id', async (req, res) => {
    const id = parseInput(z.object({ id: uuid }).strict(), req.params).id;
    res.json({ user: await updateUser(prisma, ctx(req), id, parseInput(userUpdate, req.body)) });
  });

  router.get('/companies', async (_req, res) =>
    res.json({ companies: await listCompanies(prisma) }),
  );
  router.post('/companies', async (req, res) => {
    res
      .status(201)
      .json({
        company: await createCompany(prisma, ctx(req), parseInput(companyCreate, req.body)),
      });
  });

  router.get('/projects', async (_req, res) => res.json({ projects: await listProjects(prisma) }));
  router.post('/projects', async (req, res) => {
    res
      .status(201)
      .json({
        project: await createProject(prisma, ctx(req), parseInput(projectCreate, req.body)),
      });
  });

  router.get('/packages', async (_req, res) => res.json({ packages: await listPackages(prisma) }));
  router.post('/packages', async (req, res) => {
    res
      .status(201)
      .json({
        package: await createPackage(prisma, ctx(req), parseInput(packageCreate, req.body)),
      });
  });
  router.put('/packages/:id/engineers', async (req, res) => {
    const { userIds } = parseInput(engineersSet, req.body);
    res.json({ package: await setPackageEngineers(prisma, ctx(req), params(req), userIds) });
  });

  router.get('/layers', async (_req, res) => res.json(await listLayers(prisma)));
  router.post('/layers', async (req, res) => {
    res
      .status(201)
      .json({ layer: await addLayer(prisma, ctx(req), parseInput(layerCreate, req.body)) });
  });
  router.put('/layers/order', async (req, res) => {
    const { layerIds } = parseInput(layerOrder, req.body);
    res.json({ layers: await reorderLayers(prisma, ctx(req), layerIds) });
  });

  if (devClock) {
    const view = () => ({
      now: devClock.now().toISOString(),
      offsetMs: devClock.offsetMs,
      devClock: true,
    });
    router.get('/clock', (_req, res) => res.json(view()));
    router.post('/clock', async (req, res) => {
      const body = parseInput(clockSet, req.body);
      const before = devClock.now();
      const target =
        body.now !== undefined
          ? new Date(body.now)
          : new Date(before.getTime() + body.advanceHours * 3_600_000);
      if (!devClock.setTo(target)) {
        throw new AppError(
          409,
          ERROR_CODES.INVALID_TRANSITION,
          'The development clock only moves forward (history must never go back in time).',
        );
      }
      await writeAudit(prisma, {
        entityType: 'dev_clock',
        entityId: 'clock',
        action: 'set',
        actor: req.session.actor,
        oldValue: { now: before.toISOString() },
        newValue: { now: devClock.now().toISOString(), offsetMs: devClock.offsetMs },
        requestId: req.id,
        at: new Date(),
      });
      res.json(view());
    });
  }

  return router;
}
