// Error mapping with real database errors (ARCHITECTURE §16, DEC-15): a
// unique violation from Prisma surfaces as 409 CONFLICT through the real error
// handler; an unreachable database during login is a generic 500.
import express from 'express';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { errorHandler } from '../../../src/middleware/errorHandler.js';
import { mapDbError } from '../../../src/db/errors.js';
import { API, Client, EMAILS, PASSWORD, buildApp, setupSeededDatabase } from './support.js';

describe.skipIf(!TEST_URL)('database errors through the error handler', () => {
  let env;

  beforeAll(async () => {
    env = await setupSeededDatabase();
  });

  afterAll(async () => {
    await env?.close();
  });

  it('a duplicate e-mail (Prisma P2002 on app_user_email_key) → 409 CONFLICT naming the field', async () => {
    const { rows } = await env.db.pool.query(
      'SELECT company_id, password_hash FROM app_user WHERE email = $1',
      [EMAILS.pm],
    );
    // A tiny router doing what an admin "create user" would do, with the real
    // Prisma client (roadtrack_app role) and the real error handler.
    const mini = express();
    mini.post('/users', async (_req, res) => {
      const user = await env.prisma.user.create({
        data: {
          email: EMAILS.pm,
          name: 'Duplicate',
          role: 'PROJECT_MANAGER',
          companyId: rows[0].company_id,
          passwordHash: rows[0].password_hash,
        },
      });
      res.status(201).json({ id: user.id });
    });
    const errors = [];
    mini.use(errorHandler({ logger: { error: (o) => errors.push(o) } }));

    const res = await request(mini).post('/users');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: {
        code: 'CONFLICT',
        message: 'This email is already in use.',
        details: { field: 'email' },
      },
    });
    expect(res.text).not.toContain('app_user');
    expect(res.text).not.toContain(EMAILS.pm);
    expect(errors).toHaveLength(0); // a client error, not an unhandled one
  });

  it('the raw Prisma error carries SQLSTATE 23505 and the constraint name', async () => {
    const { rows } = await env.db.pool.query(
      'SELECT company_id, password_hash FROM app_user WHERE email = $1',
      [EMAILS.admin],
    );
    let caught;
    try {
      await env.prisma.user.create({
        data: {
          email: EMAILS.admin,
          name: 'Duplicate',
          role: 'ADMIN',
          companyId: rows[0].company_id,
          passwordHash: rows[0].password_hash,
        },
      });
    } catch (err) {
      caught = err;
    }
    expect(caught?.code).toBe('P2002');
    const mapped = mapDbError(caught);
    expect(mapped).toMatchObject({ status: 409, code: 'CONFLICT', sqlstate: '23505' });
    expect(mapped.constraint).toBe('app_user_email_key');
    expect(mapped.details).toEqual({ field: 'email' });
  });
});

describe.skipIf(!TEST_URL)('database down during login', () => {
  let unreachable;
  let app;

  beforeAll(async () => {
    const { createPrisma } = await import('../../../src/db/client.js');
    unreachable = createPrisma({
      connectionString: 'postgresql://nobody:s3cret-db-pass@127.0.0.1:1/none',
      max: 1,
    });
    ({ app } = await buildApp({ prisma: unreachable, logger: pino({ level: 'silent' }) }));
  });

  afterAll(async () => {
    await unreachable?.$disconnect();
  });

  it('→ 500 INTERNAL with the generic message, no session, no details', async () => {
    const c = new Client(app);
    const res = await c.login(EMAILS.pm, PASSWORD);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'INTERNAL', message: 'An unexpected error occurred.' },
    });
    expect(res.text).not.toMatch(/ECONNREFUSED|127\.0\.0\.1|s3cret|prisma|nobody/i);
    expect(c.session).toBeUndefined();
  });

  it('GET /auth/me without a cookie is still a clean 401 (no database needed)', async () => {
    const res = await request(app).get(`${API}/auth/me`);
    expect(res.status).toBe(401);
  });
});
