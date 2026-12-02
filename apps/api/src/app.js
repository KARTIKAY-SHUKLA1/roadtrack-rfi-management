import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { API_PREFIX, HEALTH_PATH } from '@roadtrack/shared';
import { requestId } from './middleware/requestId.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import { sessionContext } from './middleware/auth.js';
import { csrfCheck, jsonOnly, originCheck } from './middleware/requestSecurity.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { packagesRouter } from './routes/packages.js';
import { rfisRouter } from './routes/rfis.js';
import { riskFlagsRouter } from './routes/riskFlags.js';
import { adminRouter } from './routes/admin.js';
import { layersRouter } from './routes/layers.js';
import { auditRouter } from './routes/audit.js';

/**
 * Builds the Express application. Dependencies are injected so tests can
 * run the real middleware stack against a test database.
 *
 * Order matters:
 *   request id, logging, security headers
 *   health check (GET only, no session needed)
 *   write protection: Origin/Referer allowlist, then JSON-only (415)
 *   JSON body parser (100 kb)
 *   session (cookie -> JWT -> user row), then the CSRF token check
 *   routes, 404, error envelope
 *
 * @param {{ db: object, prisma: object, auth: object, logger: object, version?: string,
 *   clock?: () => Date, devClock?: object }} deps
 *   devClock: development clock (lib/devClock.js); its /admin/clock route is
 *   mounted only when given, and server.js never gives it in production
 *   auth: from createAuthConfig (auth/config.js); clock: the command clock
 *   (defaults to the auth clock; the development clock override arrives in M7)
 */
export function createApp({
  db,
  prisma,
  auth,
  logger,
  version = '0.1.0',
  clock,
  devClock,
  trustProxy = 'loopback, uniquelocal',
}) {
  if (auth === null || typeof auth !== 'object') {
    throw new TypeError('createApp: auth configuration is required');
  }
  const app = express();

  app.disable('x-powered-by');
  // which reverse proxies may set X-Forwarded-For (nginx in Docker; TRUST_PROXY elsewhere)
  app.set('trust proxy', trustProxy);

  app.use(requestId());
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id,
      autoLogging: { ignore: (req) => req.url === HEALTH_PATH },
    }),
  );
  app.use(helmet());

  app.use(HEALTH_PATH, healthRouter({ db, version }));

  app.use(originCheck(auth.allowedOrigins));
  app.use(jsonOnly());
  app.use(express.json({ limit: '100kb' }));
  app.use(sessionContext({ prisma, auth }));
  app.use(csrfCheck({ auth }));

  app.use(`${API_PREFIX}/auth`, authRouter({ prisma, auth }));
  const now = clock ?? auth.now;
  app.use(`${API_PREFIX}/layers`, layersRouter({ prisma, auth }));
  app.use(`${API_PREFIX}/audit`, auditRouter({ prisma, auth }));
  app.use(`${API_PREFIX}/packages`, packagesRouter({ prisma, auth, clock: now }));
  app.use(`${API_PREFIX}/rfis`, rfisRouter({ prisma, auth, clock: now }));
  app.use(`${API_PREFIX}/risk-flags`, riskFlagsRouter({ prisma, auth, clock: now }));
  // admin setup; its development-clock routes exist only with a dev clock (never in production)
  app.use(`${API_PREFIX}/admin`, adminRouter({ prisma, auth, clock: now, devClock }));

  app.use(notFound());
  app.use(errorHandler({ logger }));

  return app;
}
