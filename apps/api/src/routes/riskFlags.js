// /api/v1/risk-flags (Variant B recovery; ARCHITECTURE §11, §16; M6b)
//   GET  /?packageId&rfiId&open    flags the user may see
//   GET  /:id                      one flag (404 out of scope)
//   POST /:id/clear   { note }     CLEARED once the lower layer is certified again
//   POST /:id/revoke  { expectedVersion, reason }   REVOKED: revokes the flagged
//                                  approval under the flag (all pieces, DEC-12)
import { Router } from 'express';
import { z } from 'zod';
import { ERROR_CODES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { parseInput } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { clearFlag, getFlag, listFlags } from '../rfi/flags.js';
import { resolveFlagByRevoke } from '../rfi/revocation.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const listSchema = z
  .object({
    packageId: z.coerce.number().int().min(1).optional(),
    rfiId: z.string().regex(UUID, 'rfiId must be an id').optional(),
    open: z.enum(['true', 'false']).optional(),
  })
  .strict();
const clearSchema = z.object({ note: z.string().max(2000).optional() }).strict();
const revokeSchema = z
  .object({ expectedVersion: z.number().int().min(0), reason: z.string().max(2000).optional() })
  .strict();

function flagId(req) {
  if (!UUID.test(req.params.id)) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
  return req.params.id.toLowerCase();
}

/** @param {{ prisma: object, auth: object, clock: () => Date }} deps */
export function riskFlagsRouter({ prisma, auth, clock }) {
  const router = Router();
  router.use(requireAuth({ auth }));
  const ctx = (req) => ({ actor: req.session.actor, now: clock(), requestId: req.id });

  router.get('/', async (req, res) => {
    const q = parseInput(listSchema, req.query);
    const flags = await listFlags(prisma, req.session.actor, {
      packageId: q.packageId,
      rfiId: q.rfiId?.toLowerCase(),
      open: q.open === undefined ? undefined : q.open === 'true',
    });
    res.json({ flags });
  });

  router.get('/:id', async (req, res) => {
    res.json({ flag: await getFlag(prisma, req.session.actor, flagId(req)) });
  });

  router.post('/:id/clear', async (req, res) => {
    const id = flagId(req);
    const { note } = parseInput(clearSchema, req.body);
    await clearFlag(prisma, ctx(req), { flagId: id, note });
    res.json({ flag: await getFlag(prisma, req.session.actor, id) });
  });

  router.post('/:id/revoke', async (req, res) => {
    const id = flagId(req);
    const { expectedVersion, reason } = parseInput(revokeSchema, req.body);
    const result = await resolveFlagByRevoke(prisma, ctx(req), {
      flagId: id,
      expectedVersion,
      reason,
    });
    res.json({
      flag: await getFlag(prisma, req.session.actor, id),
      pieces: result.pieces,
      reworkIds: result.reworkIds,
      flagsRaised: result.flagIds.length,
    });
  });

  return router;
}
