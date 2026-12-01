// Prisma Client factory (ARCHITECTURE §4, §13). Prisma 7 talks to
// PostgreSQL through a driver adapter: @prisma/adapter-pg wraps a `pg` pool,
// so the API uses the same driver as the health check and the tests.
//
// The client is generated into apps/api/generated/prisma (gitignored) by
// `prisma generate`; nothing else in src/db imports it, so the pure modules
// (errors.js, transactions.js) and their unit tests work without generation.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/index.js';
import { withUtcSession } from './connection.js';

/**
 * Creates a Prisma Client backed by a `pg` pool.
 * @param {{ connectionString: string, max?: number }} options
 *   connectionString: PostgreSQL URL; max: pool size (default 10).
 * @returns {PrismaClient}
 */
export function createPrisma({ connectionString, max = 10 }) {
  if (typeof connectionString !== 'string' || connectionString === '') {
    throw new TypeError('createPrisma: connectionString is required');
  }
  if (!Number.isInteger(max) || max < 1) {
    throw new TypeError('createPrisma: max must be a positive integer');
  }
  // Prisma's pg adapter sends and reads DateTime values as timestamps without
  // an offset, i.e. as UTC wall-clock time. If the session TimeZone were not
  // UTC, PostgreSQL would read them as local time and store shifted instants
  // (observed: a server whose TimeZone was not UTC stored 09:30Z shifted by
  // its UTC offset), which SQL, triggers and plain `pg` readers would see.
  // Pin every session to UTC.
  const adapter = new PrismaPg({ connectionString: withUtcSession(connectionString), max });
  return new PrismaClient({ adapter });
}
