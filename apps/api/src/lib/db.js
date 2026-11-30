import pg from 'pg';

/**
 * PostgreSQL connection pool. In M0 it only backs the health check;
 * Prisma (M2) shares the same driver through @prisma/adapter-pg.
 */
export function createDb({ connectionString, pingTimeoutMs = 2000 }) {
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: pingTimeoutMs });

  return {
    /** Resolves when the database answers a trivial query within the timeout. */
    async ping() {
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('database ping timed out')), pingTimeoutMs);
      });
      try {
        await Promise.race([pool.query('SELECT 1'), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => pool.end(),
  };
}
