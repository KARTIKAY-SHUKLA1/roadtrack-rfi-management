// /api/v1/layers: the global layer order (reference data), bottom first.
// Any signed-in user may read it (forms and filters need it); only admins
// change it (/admin/layers).
import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';

/** @param {{ prisma: object, auth: object }} deps */
export function layersRouter({ prisma, auth }) {
  const router = Router();
  router.use(requireAuth({ auth }));
  router.get('/', async (_req, res) => {
    const layers = await prisma.layer.findMany({
      select: { id: true, code: true, name: true, sequence: true },
      orderBy: { sequence: 'asc' },
    });
    res.json({ layers });
  });
  return router;
}
