// /api/v1/admin/clock (development only; C10, BR-63, DEC-35). Mounted only
// when a development clock exists (never in production).
//   GET  /clock               { now, offsetMs }
//   POST /clock { now }       move the clock forward to an ISO date-time
//   POST /clock { advanceHours }  move it forward by some hours
import { Router } from 'express';
import { z } from 'zod';
import { ERROR_CODES, ROLES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { parseInput } from '../lib/validate.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { writeAudit } from '../db/audit.js';

const setSchema = z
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

/** @param {{ prisma: object, auth: object, devClock: object }} deps */
export function adminRouter({ prisma, auth, devClock }) {
  const router = Router();
  router.use(requireAuth({ auth }), requireRole(ROLES.ADMIN));
  const view = () => ({
    now: devClock.now().toISOString(),
    offsetMs: devClock.offsetMs,
    devClock: true,
  });

  router.get('/clock', (_req, res) => {
    res.set('Cache-Control', 'no-store').json(view());
  });

  router.post('/clock', async (req, res) => {
    const body = parseInput(setSchema, req.body);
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
      actor: { id: req.session.user.id, role: req.session.user.role },
      oldValue: { now: before.toISOString() },
      newValue: { now: devClock.now().toISOString(), offsetMs: devClock.offsetMs },
      requestId: req.id,
      at: new Date(),
    });
    res.set('Cache-Control', 'no-store').json(view());
  });

  return router;
}
