import { Router } from 'express';

/**
 * Liveness + database readiness. Used by Docker health checks, the CI
 * smoke test and the web app's status badge.
 * 200 {status:"ok", db:"ok"} or 503 {status:"degraded", db:"error"}.
 */
export function healthRouter({ db, version }) {
  const router = Router();

  router.get('/', async (_req, res) => {
    let dbStatus = 'ok';
    try {
      await db.ping();
    } catch {
      dbStatus = 'error';
    }
    const healthy = dbStatus === 'ok';
    res
      .status(healthy ? 200 : 503)
      .set('Cache-Control', 'no-store')
      .json({ status: healthy ? 'ok' : 'degraded', db: dbStatus, version });
  });

  return router;
}
