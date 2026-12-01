// /api/v1/rfis (ARCHITECTURE §7, §16; M4). Thin HTTP layer: input
// validation, then the service (rfi/service.js) or read model (rfi/views.js).
//   GET    /                 list (scoped; ?packageId&layerId&status&from&to)
//   GET    /:id              detail with allowedActions, revisions, timeline
//   POST   /                 create a DRAFT                       (contractor)
//   PATCH  /:id              edit a DRAFT's range / description   (contractor)
//   POST   /:id/submit|schedule|inspect|approve|reject            (§7 roles)
//   POST   /:id/revise       new DRAFT revision of a REJECTED RFI (contractor)
//   POST   /:id/revoke       Variant B: revoke a range after a failed lab test
//   GET    /:id/revocation-impact?from&to  what revoke would do (no writes)
//   POST   /:id/partial-approve  approve one proper part; leftovers become
//                            DRAFT revisions (engineer; M5)
// Every command body carries expectedVersion (409 STALE_RFI when outdated).
// The actor always comes from the session, never from the body.
import { Router } from 'express';
import { z } from 'zod';
import {
  ERROR_CODES,
  RFI_ACTIONS,
  chainageRangeInput,
  chainageString,
  rfiStatusSchema,
} from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { parseInput } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { createRfi, editRfi, partApproveRfi, performAction, reviseRfi } from '../rfi/service.js';
import { getRfiDetail, listRfis } from '../rfi/views.js';
import { previewRevocation, revokeRfi } from '../rfi/revocation.js';

const id = z.coerce.number().int().min(1).max(2_147_483_647);
const version = z.number({ error: 'expectedVersion is required' }).int().min(0);
const description = z.string().trim().max(2000);

const createSchema = z
  .object({
    packageId: z.number().int().min(1),
    layerId: z.number().int().min(1),
    from: chainageString,
    to: chainageString,
    description: description.optional(),
  })
  .strict()
  .refine((b) => b.from < b.to, { error: '"to" must be after "from"', path: ['to'] });

const editSchema = z
  .object({
    expectedVersion: version,
    from: z.string().optional(),
    to: z.string().optional(),
    description: description.optional(),
  })
  .strict()
  .refine((b) => (b.from === undefined) === (b.to === undefined), {
    error: 'from and to must be given together',
    path: ['to'],
  })
  .refine((b) => b.from !== undefined || b.description !== undefined, {
    error: 'nothing to change: give from/to and/or description',
  });

const versionOnly = z.object({ expectedVersion: version }).passthrough();

const listSchema = z
  .object({
    packageId: id.optional(),
    layerId: id.optional(),
    status: rfiStatusSchema.optional(),
    from: z.string().optional(),
    to: z.string().optional(),
  })
  .strict()
  .refine((q) => (q.from === undefined) === (q.to === undefined), {
    error: 'from and to must be given together',
    path: ['to'],
  });

const notFound = () => new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function rfiId(req) {
  if (!UUID.test(req.params.id)) throw notFound(); // cannot exist
  return req.params.id.toLowerCase();
}

/** @param {{ prisma: object, auth: object, clock: () => Date }} deps */
export function rfisRouter({ prisma, auth, clock }) {
  const router = Router();
  router.use(requireAuth({ auth }));

  const ctx = (req) => ({ actor: req.session.actor, now: clock(), requestId: req.id });
  const detail = (req, rfi) => getRfiDetail(prisma, req.session.actor, rfi);

  router.get('/', async (req, res) => {
    const q = parseInput(listSchema, req.query);
    const filters = { packageId: q.packageId, layerId: q.layerId, status: q.status };
    if (q.from !== undefined)
      filters.range = parseInput(chainageRangeInput, { from: q.from, to: q.to });
    res.json(await listRfis(prisma, req.session.actor, filters));
  });

  router.get('/:id', async (req, res) => {
    res.json({ rfi: await detail(req, rfiId(req)) });
  });

  router.post('/', async (req, res) => {
    const body = parseInput(createSchema, req.body);
    const created = await createRfi(prisma, ctx(req), {
      packageId: body.packageId,
      layerId: body.layerId,
      range: { start: body.from, end: body.to },
      description: body.description,
    });
    res
      .status(201)
      .location(`${req.baseUrl}/${created}`)
      .json({ rfi: await detail(req, created) });
  });

  router.patch('/:id', async (req, res) => {
    const target = rfiId(req);
    const body = parseInput(editSchema, req.body);
    const input = { rfiId: target, expectedVersion: body.expectedVersion };
    if (body.from !== undefined)
      input.range = parseInput(chainageRangeInput, { from: body.from, to: body.to });
    if (body.description !== undefined) input.description = body.description;
    await editRfi(prisma, ctx(req), input);
    res.json({ rfi: await detail(req, target) });
  });

  router.post('/:id/revise', async (req, res) => {
    const target = rfiId(req);
    const { expectedVersion, ...rest } = parseInput(versionOnly, req.body);
    if (Object.keys(rest).length > 0) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION,
        'revise takes no input besides expectedVersion.',
      );
    }
    const created = await reviseRfi(prisma, ctx(req), { rfiId: target, expectedVersion });
    res
      .status(201)
      .location(`${req.baseUrl}/${created}`)
      .json({ rfi: await detail(req, created) });
  });

  const previewQuery = z.object({ from: z.string(), to: z.string() }).strict();

  router.get('/:id/revocation-impact', async (req, res) => {
    const target = rfiId(req);
    const { from, to } = parseInput(previewQuery, req.query);
    const impact = await previewRevocation(prisma, req.session.actor, {
      rfiId: target,
      from,
      to,
      now: clock(),
    });
    res.set('Cache-Control', 'no-store');
    res.json({ impact });
  });

  router.post('/:id/revoke', async (req, res) => {
    const target = rfiId(req);
    const { expectedVersion, ...payload } = parseInput(versionOnly, req.body);
    const result = await revokeRfi(prisma, ctx(req), { rfiId: target, expectedVersion, payload });
    res.json({
      rfi: await detail(req, target),
      reworkId: result.reworkId,
      flagsRaised: result.flagIds.length,
    });
  });

  router.post('/:id/partial-approve', async (req, res) => {
    const target = rfiId(req);
    const { expectedVersion, ...payload } = parseInput(versionOnly, req.body);
    await partApproveRfi(prisma, ctx(req), { rfiId: target, expectedVersion, payload });
    res.json({ rfi: await detail(req, target) });
  });

  for (const action of [
    RFI_ACTIONS.SUBMIT,
    RFI_ACTIONS.SCHEDULE,
    RFI_ACTIONS.INSPECT,
    RFI_ACTIONS.APPROVE,
    RFI_ACTIONS.REJECT,
  ]) {
    router.post(`/:id/${action}`, async (req, res) => {
      const target = rfiId(req);
      const { expectedVersion, ...rest } = parseInput(versionOnly, req.body);
      await performAction(prisma, ctx(req), {
        rfiId: target,
        action,
        expectedVersion,
        payload: rest,
      });
      res.json({ rfi: await detail(req, target) });
    });
  }

  return router;
}
