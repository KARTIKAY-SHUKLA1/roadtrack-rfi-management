// Audit timestamps of auth events must be the command clock, whatever the
// database's default TimeZone. createPrisma (src/db/client.js) pins every
// session to UTC because Prisma's pg adapter sends DateTime values as UTC
// wall-clock time. These tests give the test database a non-UTC default
// TimeZone so a missing pin is visible on any server (CI runs PostgreSQL in
// UTC, where the defect would be hidden).
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import { Client, EMAILS, PASSWORD, asAppRole, buildApp } from './support.js';

const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);

describe.skipIf(!TEST_URL)('auth audit clock vs database TimeZone', () => {
  let db;
  const clients = [];

  async function prismaFor(url) {
    const { createPrisma } = await import('../../../src/db/client.js');
    const prisma = createPrisma({ connectionString: url, max: 2 });
    clients.push(prisma);
    return prisma;
  }

  async function sessionTimeZone(prisma) {
    const [row] = await prisma.$queryRawUnsafe("SELECT current_setting('TimeZone') AS tz");
    return row.tz;
  }

  beforeAll(async () => {
    const { seed } = await import('../../../src/db/seed.js');
    db = await createTestDatabase();
    await db.pool.query(`ALTER DATABASE "${db.name}" SET timezone TO 'America/St_Johns'`);
    // New connections pick up the database default.
    const probe = new pg.Client({ connectionString: db.url });
    await probe.connect();
    const { rows } = await probe.query("SELECT current_setting('TimeZone') AS tz");
    await probe.end();
    expect(rows[0].tz).toBe('America/St_Johns');
    await seed({ prisma: await prismaFor(db.url), password: PASSWORD });
  });

  afterAll(async () => {
    await Promise.all(clients.map((p) => p.$disconnect()));
    await db?.drop();
  });

  async function loginAndReadAuditTime(prisma, requestId) {
    const { app } = await buildApp({ prisma, now: () => NOW });
    const c = new Client(app);
    const res = await c.login(EMAILS.pm, PASSWORD, { headers: { 'X-Request-Id': requestId } });
    expect(res.status).toBe(200);
    const { rows } = await db.pool.query(
      "SELECT created_at FROM audit_log WHERE action = 'auth.login' AND request_id = $1",
      [requestId],
    );
    expect(rows).toHaveLength(1);
    return rows[0].created_at.toISOString();
  }

  it('plain connection URL: the session is UTC and the audit row has the command clock', async () => {
    const prisma = await prismaFor(db.url);
    expect(await sessionTimeZone(prisma)).toBe('UTC');
    expect(await loginAndReadAuditTime(prisma, 'clock-plain')).toBe(NOW.toISOString());
  });

  // Defect in src/db/client.js: `pg` lets a connection string's `options`
  // parameter replace the pool's `options: '-c TimeZone=UTC'`, so a URL such
  // as ...?options=-c role=roadtrack_app (used to run as the least-privilege
  // role) silently loses the UTC pin, and every DateTime written is shifted by
  // the server's UTC offset.
  it('URL with its own options (role=roadtrack_app): the session is still UTC', async () => {
    const prisma = await prismaFor(asAppRole(db.url, { pinUtc: false }));
    expect(await sessionTimeZone(prisma)).toBe('UTC');
  });

  it('URL with its own options: the auth.login audit row has the command clock', async () => {
    const prisma = await prismaFor(asAppRole(db.url, { pinUtc: false }));
    expect(await loginAndReadAuditTime(prisma, 'clock-options')).toBe(NOW.toISOString());
  });
});
