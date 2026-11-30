import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import pino from 'pino';
import { createApp } from '../../src/app.js';
import { createDb } from '../../src/lib/db.js';

// Integration tests run only against an explicitly configured database
// (PostgreSQL 17 service in CI). Locally they are skipped, not failed,
// when TEST_DATABASE_URL is absent; CI sets REQUIRE_INTEGRATION_DB=true
// so a missing database can never turn into a silently green build.
const url = process.env.TEST_DATABASE_URL;
if (!url && process.env.REQUIRE_INTEGRATION_DB === 'true') {
  throw new Error('REQUIRE_INTEGRATION_DB is set but TEST_DATABASE_URL is missing');
}

describe.skipIf(!url)('health endpoint against a real PostgreSQL', () => {
  const db = url ? createDb({ connectionString: url }) : null;
  afterAll(async () => db?.close());

  it('reports {status:"ok", db:"ok"}', async () => {
    const app = createApp({ db, logger: pino({ level: 'silent' }) });
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'ok' });
  });

  it('reports db:"error" when the database is unreachable', async () => {
    const unreachable = createDb({
      connectionString: 'postgresql://nobody:nothing@127.0.0.1:1/none',
      pingTimeoutMs: 500,
    });
    const app = createApp({ db: unreachable, logger: pino({ level: 'silent' }) });
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'degraded', db: 'error' });
    await unreachable.close();
  });
});
