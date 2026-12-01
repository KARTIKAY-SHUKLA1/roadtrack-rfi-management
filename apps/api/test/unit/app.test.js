import { describe, expect, it } from 'vitest';
import request from 'supertest';
import pino from 'pino';
import express from 'express';
import { createApp } from '../../src/app.js';
import { errorHandler } from '../../src/middleware/errorHandler.js';
import { AppError } from '../../src/lib/errors.js';
import { createAuthConfig } from '../../src/auth/config.js';

// No database in unit tests: requests here never carry a session cookie, so
// the session middleware never queries Prisma.
const ORIGIN = 'http://localhost:8080';
const auth = createAuthConfig({
  jwtSecret: 'unit-test-secret-0123456789abcdefghijklmnop',
  production: false,
  allowedOrigins: [ORIGIN],
});
const build = (deps) => createApp({ prisma: null, auth, ...deps });

const logger = pino({ level: 'silent' });
const healthyDb = { ping: async () => {} };
const brokenDb = {
  ping: async () => {
    throw new Error('connection refused');
  },
};

describe('GET /api/v1/health', () => {
  it('returns 200 {status:"ok", db:"ok"} when the database answers', async () => {
    const res = await request(build({ db: healthyDb, logger, version: '9.9.9' })).get(
      '/api/v1/health',
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'ok', version: '9.9.9' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('returns 503 {status:"degraded", db:"error"} when the database is down', async () => {
    const res = await request(build({ db: brokenDb, logger })).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'degraded', db: 'error' });
  });
});

describe('cross-cutting middleware', () => {
  const app = build({ db: healthyDb, logger });

  it('generates a request id and echoes it in X-Request-Id', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('reuses a well-formed incoming X-Request-Id', async () => {
    const res = await request(app).get('/api/v1/health').set('X-Request-Id', 'proxy-abc.123');
    expect(res.headers['x-request-id']).toBe('proxy-abc.123');
  });

  it('replaces a malformed incoming X-Request-Id', async () => {
    const res = await request(app).get('/api/v1/health').set('X-Request-Id', 'bad id <script>');
    expect(res.headers['x-request-id']).not.toBe('bad id <script>');
  });

  it('sets security headers and hides the framework', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('error envelope', () => {
  const app = build({ db: healthyDb, logger });

  it('returns 404 NOT_FOUND for unknown routes', async () => {
    const res = await request(app).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'No route for GET /api/v1/nope' },
    });
  });

  it('returns 400 INVALID_JSON for a malformed JSON body', async () => {
    const res = await request(app)
      .post('/api/v1/anything')
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('returns 413 PAYLOAD_TOO_LARGE above the 100 kb body limit', async () => {
    const res = await request(app)
      .post('/api/v1/anything')
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ blob: 'x'.repeat(200 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('maps unexpected errors to 500 INTERNAL without leaking details', async () => {
    const mini = express();
    mini.get('/boom', () => {
      throw new Error('secret internal detail');
    });
    mini.use(errorHandler({ logger }));
    const res = await request(mini).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'INTERNAL', message: 'An unexpected error occurred.' },
    });
    expect(res.text).not.toContain('secret internal detail');
  });

  it('passes AppError status, code, message and details through', async () => {
    const mini = express();
    mini.get('/conflict', () => {
      throw new AppError(409, 'STALE_RFI', 'Already approved', { by: 'Eng. Rao' });
    });
    mini.use(errorHandler({ logger }));
    const res = await request(mini).get('/conflict');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: { code: 'STALE_RFI', message: 'Already approved', details: { by: 'Eng. Rao' } },
    });
  });
});
