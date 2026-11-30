import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { HEALTH_PATH } from '@roadtrack/shared';
import { requestId } from './middleware/requestId.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import { healthRouter } from './routes/health.js';

/**
 * Builds the Express application. Dependencies are injected so tests can
 * run the real middleware stack with a fake database.
 */
export function createApp({ db, logger, version = '0.1.0' }) {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, uniquelocal'); // behind the nginx reverse proxy

  app.use(requestId());
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id,
      autoLogging: { ignore: (req) => req.url === HEALTH_PATH },
    }),
  );
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));

  app.use(HEALTH_PATH, healthRouter({ db, version }));

  app.use(notFound());
  app.use(errorHandler({ logger }));

  return app;
}
