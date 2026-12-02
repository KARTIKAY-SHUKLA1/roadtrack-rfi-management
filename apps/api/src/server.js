import { loadEnv } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { createDb } from './lib/db.js';
import { createPrisma } from './db/client.js';
import { createAuthConfig } from './auth/config.js';
import { createApp } from './app.js';
import { createDevClock } from './lib/devClock.js';

// Fails fast (and exits) on invalid configuration, including a weak or
// default JWT_SECRET in production (config/env.js).
const env = loadEnv();
const logger = createLogger({ level: env.LOG_LEVEL });
const db = createDb({ connectionString: env.DATABASE_URL });
const prisma = createPrisma({ connectionString: env.DATABASE_URL });
const auth = createAuthConfig({
  jwtSecret: env.JWT_SECRET,
  production: env.NODE_ENV === 'production',
  allowedOrigins: env.ALLOWED_ORIGINS,
});
// The development clock (C10) never exists in production (BR-63).
const devClock = env.NODE_ENV === 'production' ? undefined : createDevClock();
const app = createApp({
  db,
  prisma,
  auth,
  logger,
  version: env.APP_VERSION,
  clock: devClock?.now,
  devClock,
  trustProxy: env.TRUST_PROXY,
});

const server = app.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, env: env.NODE_ENV, allowedOrigins: env.ALLOWED_ORIGINS },
    'RoadTrack API listening',
  );
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  server.close(async () => {
    await db.close().catch((err) => logger.error({ err }, 'error closing database pool'));
    await prisma.$disconnect().catch((err) => logger.error({ err }, 'error closing Prisma'));
    process.exit(0);
  });
  // Force exit if connections do not drain in time.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
