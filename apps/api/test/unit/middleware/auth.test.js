// Session middleware (src/middleware/auth.js) with a fake Prisma: token
// verification, the per-request user re-check, requireAuth and requireRole.
// The real database path is covered by test/integration/auth/.
import { randomUUID } from 'node:crypto';
import express from 'express';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createAuthConfig } from '../../../src/auth/config.js';
import { signSession } from '../../../src/auth/tokens.js';
import { errorHandler } from '../../../src/middleware/errorHandler.js';
import { requireAuth, requireRole, sessionContext } from '../../../src/middleware/auth.js';

const SECRET = 'unit-test-session-secret-0123456789abcdef';
const logger = pino({ level: 'silent' });
const auth = createAuthConfig({
  jwtSecret: SECRET,
  production: false,
  allowedOrigins: ['http://localhost:8080'],
});

const baseUser = (overrides = {}) => ({
  id: randomUUID(),
  email: 'eng@x.test',
  name: 'Eng',
  role: 'ENGINEER',
  companyId: 1,
  isActive: true,
  tokenVersion: 2,
  passwordHash: '$2b$12$notarealhashnotarealhashnotarealhashnotarealhashnota',
  packageAssignments: [{ packageId: 4 }, { packageId: 7 }],
  ...overrides,
});

/** A Prisma stand-in: user.findUnique returns `row` and records its calls. */
function fakePrisma(row) {
  const calls = [];
  return {
    calls,
    user: {
      findUnique: async (args) => {
        calls.push(args);
        if (row instanceof Error) throw row;
        return row;
      },
    },
  };
}

function app(prisma, ...guards) {
  const a = express();
  a.use(sessionContext({ prisma, auth }));
  a.get('/whoami', ...guards, (req, res) => {
    res.json({ session: req.session && { jti: req.session.jti, actor: req.session.actor } });
  });
  a.use(errorHandler({ logger }));
  return a;
}

const cookieFor = (user, now = new Date()) =>
  `rt_session=${signSession(user, { secret: SECRET, now }).token}`;

describe('sessionContext', () => {
  it('no cookie: signed out, no database query', async () => {
    const prisma = fakePrisma(baseUser());
    const res = await request(app(prisma)).get('/whoami');
    expect(res.body).toEqual({ session: null });
    expect(prisma.calls).toHaveLength(0);
  });

  it('an invalid token: signed out, no database query', async () => {
    const prisma = fakePrisma(baseUser());
    const res = await request(app(prisma)).get('/whoami').set('Cookie', 'rt_session=garbage');
    expect(res.body).toEqual({ session: null });
    expect(prisma.calls).toHaveLength(0);
  });

  it('a valid token: loads the user by id and builds the actor from the database row', async () => {
    const user = baseUser();
    const prisma = fakePrisma(user);
    const res = await request(app(prisma)).get('/whoami').set('Cookie', cookieFor(user));
    expect(prisma.calls).toHaveLength(1);
    expect(prisma.calls[0].where).toEqual({ id: user.id });
    expect(res.body.session.actor).toEqual({
      id: user.id,
      role: 'ENGINEER',
      companyId: 1,
      packageIds: [4, 7],
    });
    expect(res.body.session.jti).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('an actor without a company has no companyId', async () => {
    const user = baseUser({ companyId: null, role: 'ADMIN', packageAssignments: [] });
    const res = await request(app(fakePrisma(user)))
      .get('/whoami')
      .set('Cookie', cookieFor(user));
    expect(res.body.session.actor).toEqual({ id: user.id, role: 'ADMIN', packageIds: [] });
  });

  it.each([
    ['the user no longer exists', () => null],
    ['the user is inactive', (u) => ({ ...u, isActive: false })],
    ['the role changed', (u) => ({ ...u, role: 'ADMIN' })],
    ['the token version changed', (u) => ({ ...u, tokenVersion: u.tokenVersion + 1 })],
  ])('signed out when %s', async (_label, mutate) => {
    const user = baseUser();
    const res = await request(app(fakePrisma(mutate(user))))
      .get('/whoami')
      .set('Cookie', cookieFor(user));
    expect(res.body).toEqual({ session: null });
  });

  it('a database error becomes a generic 500', async () => {
    const user = baseUser();
    const prisma = fakePrisma(new Error('connect ECONNREFUSED 10.1.2.3:5432 password=hunter2'));
    const res = await request(app(prisma)).get('/whoami').set('Cookie', cookieFor(user));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'INTERNAL', message: 'An unexpected error occurred.' },
    });
    expect(res.text).not.toMatch(/ECONNREFUSED|hunter2|10\.1\.2\.3/);
  });
});

describe('requireAuth', () => {
  it('401 without a cookie, and no Set-Cookie', async () => {
    const res = await request(app(fakePrisma(null), requireAuth({ auth }))).get('/whoami');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('401 with a stale cookie, which is cleared', async () => {
    const user = baseUser();
    const res = await request(app(fakePrisma(null), requireAuth({ auth })))
      .get('/whoami')
      .set('Cookie', cookieFor(user));
    expect(res.status).toBe(401);
    const cleared = res.headers['set-cookie'].find((c) => c.startsWith('rt_session='));
    expect(cleared).toMatch(/^rt_session=;/);
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
    expect(cleared).toMatch(/Path=\//);
  });

  it('passes a valid session', async () => {
    const user = baseUser();
    const res = await request(app(fakePrisma(user), requireAuth({ auth })))
      .get('/whoami')
      .set('Cookie', cookieFor(user));
    expect(res.status).toBe(200);
  });
});

describe('requireRole', () => {
  it('needs at least one role', () => {
    expect(() => requireRole()).toThrow(TypeError);
  });

  it('401 without a session', async () => {
    const res = await request(app(fakePrisma(null), requireRole('ADMIN'))).get('/whoami');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('403 FORBIDDEN_ROLE for another role', async () => {
    const user = baseUser({ role: 'CONTRACTOR' });
    const res = await request(app(fakePrisma(user), requireRole('ADMIN', 'PROJECT_MANAGER')))
      .get('/whoami')
      .set('Cookie', cookieFor(user));
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: { code: 'FORBIDDEN_ROLE', message: 'Your role does not allow this action.' },
    });
  });

  it('passes a listed role (role from the database row, not the request)', async () => {
    const user = baseUser({ role: 'PROJECT_MANAGER' });
    const res = await request(app(fakePrisma(user), requireRole('ADMIN', 'PROJECT_MANAGER')))
      .get('/whoami?role=CONTRACTOR')
      .set('X-Role', 'CONTRACTOR')
      .set('Cookie', cookieFor(user));
    expect(res.status).toBe(200);
    expect(res.body.session.actor.role).toBe('PROJECT_MANAGER');
  });
});
