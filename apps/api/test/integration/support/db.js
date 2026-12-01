// Test databases for the integration suite. Each test file gets a private
// database cloned from the migrated template (see globalSetup.js), so tests
// can create layers, packages and RFIs freely without affecting each other.
import { randomBytes } from 'node:crypto';
import pg from 'pg';

/** Base URL; integration tests are skipped when it is absent. */
export const TEST_URL = process.env.TEST_DATABASE_URL;

if (!TEST_URL && process.env.REQUIRE_INTEGRATION_DB === 'true') {
  throw new Error('REQUIRE_INTEGRATION_DB is set but TEST_DATABASE_URL is missing');
}

/** The same server as TEST_URL, another database. */
export function urlFor(database) {
  const url = new URL(TEST_URL);
  url.pathname = `/${database}`;
  return url.toString();
}

export const templateName = () => `${new URL(TEST_URL).pathname.slice(1)}_tpl`;

/** Runs statements on the maintenance connection (TEST_URL). */
export async function admin(fn) {
  const client = new pg.Client({ connectionString: TEST_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const quote = (name) => `"${name.replaceAll('"', '""')}"`;

/**
 * Creates a fresh, fully migrated database for one test file.
 * @returns {Promise<{ name: string, url: string, pool: pg.Pool, drop: () => Promise<void> }>}
 */
export async function createTestDatabase() {
  const name = `rt_it_${randomBytes(6).toString('hex')}`;
  await admin(async (client) => {
    // Two clones of one template at the same moment can collide ("source
    // database is being accessed by other users", 55006): retry briefly.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await client.query(`CREATE DATABASE ${quote(name)} TEMPLATE ${quote(templateName())}`);
        return;
      } catch (err) {
        if (err.code !== '55006' || attempt >= 50) throw err;
        await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
      }
    }
  });
  const url = urlFor(name);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return {
    name,
    url,
    pool,
    async drop() {
      await pool.end();
      await admin((client) => client.query(`DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`));
    },
  };
}
