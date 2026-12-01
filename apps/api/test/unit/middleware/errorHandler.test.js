// Error envelope (src/middleware/errorHandler.js): domain errors get their
// status from lib/httpStatus.js, FORBIDDEN_SCOPE looks exactly like "not
// found", database errors are mapped, Retry-After is sent for rate limits.
// The 500 / AppError pass-through basics are in test/unit/app.test.js.
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@roadtrack/shared';
import { AppError } from '../../../src/lib/errors.js';
import { DomainError } from '../../../src/domain/errors.js';
import { errorHandler } from '../../../src/middleware/errorHandler.js';

function capturingLogger() {
  const errors = [];
  return { errors, error: (obj, msg) => errors.push({ obj, msg }) };
}

function appThrowing(err, logger = capturingLogger()) {
  const app = express();
  app.use((req, _res, next) => {
    req.id = 'req-123';
    next();
  });
  app.get('/x', () => {
    throw err;
  });
  app.use(errorHandler({ logger }));
  return app;
}

const pgError = (code, message, constraint) =>
  Object.assign(new Error(message), { severity: 'ERROR', code, constraint });

describe('domain errors', () => {
  it('FORBIDDEN_SCOPE → 404 NOT_FOUND with the generic body and no details', async () => {
    const err = new DomainError(
      ERROR_CODES.FORBIDDEN_SCOPE,
      'Engineer is not assigned to package PKG-2',
      { packageId: 2 },
    );
    const res = await request(appThrowing(err)).get('/x');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
    expect(res.text).not.toContain('PKG-2');
  });

  it('FORBIDDEN_SCOPE body equals the body of a plain 404 NOT_FOUND AppError', async () => {
    const scope = await request(
      appThrowing(new DomainError(ERROR_CODES.FORBIDDEN_SCOPE, 'out of scope')),
    ).get('/x');
    const missing = await request(appThrowing(new AppError(404, 'NOT_FOUND', 'Not found.'))).get(
      '/x',
    );
    expect(scope.status).toBe(missing.status);
    expect(scope.body).toEqual(missing.body);
  });

  it.each([
    [ERROR_CODES.INVALID_TRANSITION, 409],
    [ERROR_CODES.STALE_RFI, 409],
    [ERROR_CODES.OVERLAP, 409],
    [ERROR_CODES.FORBIDDEN_ROLE, 403],
    [ERROR_CODES.LAYER_NOT_CERTIFIED, 422],
    [ERROR_CODES.AT_RISK, 422],
    [ERROR_CODES.RANGE_OUTSIDE_PACKAGE, 422],
    [ERROR_CODES.INVALID_RANGE, 400],
    [ERROR_CODES.REASON_REQUIRED, 400],
  ])('%s → %i with code, message and details', async (code, status) => {
    const err = new DomainError(code, `explained ${code}`, { stretch: [1, 2] });
    const res = await request(appThrowing(err)).get('/x');
    expect(res.status).toBe(status);
    expect(res.body).toEqual({
      error: { code, message: `explained ${code}`, details: { stretch: [1, 2] } },
    });
  });

  it('omits details when the domain error has none', async () => {
    const res = await request(appThrowing(new DomainError(ERROR_CODES.STALE_RFI, 'stale'))).get(
      '/x',
    );
    expect(res.body).toEqual({ error: { code: 'STALE_RFI', message: 'stale' } });
  });

  it('a domain error is a client error: not logged as unhandled', async () => {
    const logger = capturingLogger();
    await request(appThrowing(new DomainError(ERROR_CODES.OVERLAP, 'x'), logger)).get('/x');
    expect(logger.errors).toHaveLength(0);
  });
});

describe('database errors', () => {
  it('23505 on app_user_email_key → 409 CONFLICT naming the field', async () => {
    const err = pgError(
      '23505',
      'duplicate key value violates unique constraint "app_user_email_key"',
      'app_user_email_key',
    );
    const res = await request(appThrowing(err)).get('/x');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: {
        code: 'CONFLICT',
        message: 'This email is already in use.',
        details: { field: 'email' },
      },
    });
  });

  it('a database programming error → 500 INTERNAL without database text, logged', async () => {
    const logger = capturingLogger();
    const err = pgError('RT010', 'audit_log is append-only (secret table detail)');
    const res = await request(appThrowing(err, logger)).get('/x');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'INTERNAL', message: 'An unexpected error occurred.' },
    });
    expect(res.text).not.toContain('append-only');
    expect(logger.errors).toHaveLength(1);
    expect(logger.errors[0].obj.requestId).toBe('req-123');
  });

  it('lock timeout 55P03 → 503 BUSY_RETRY', async () => {
    const res = await request(appThrowing(pgError('55P03', 'lock timeout'))).get('/x');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('BUSY_RETRY');
  });
});

describe('Retry-After and logging', () => {
  it('sends Retry-After for an AppError that carries retryAfterSeconds', async () => {
    const err = new AppError(429, 'RATE_LIMITED', 'Too many failed sign-in attempts.');
    err.retryAfterSeconds = 37;
    const res = await request(appThrowing(err)).get('/x');
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('37');
    expect(res.body).toEqual({
      error: { code: 'RATE_LIMITED', message: 'Too many failed sign-in attempts.' },
    });
  });

  it('no Retry-After otherwise', async () => {
    const res = await request(appThrowing(new AppError(401, 'UNAUTHENTICATED', 'no'))).get('/x');
    expect(res.headers['retry-after']).toBeUndefined();
  });

  it('logs unexpected errors with the request id; 4xx are not logged', async () => {
    const logger = capturingLogger();
    await request(appThrowing(new Error('kaput'), logger)).get('/x');
    expect(logger.errors).toHaveLength(1);
    expect(logger.errors[0].obj.err.message).toBe('kaput');
    const quiet = capturingLogger();
    await request(appThrowing(new AppError(403, 'FORBIDDEN_ROLE', 'no'), quiet)).get('/x');
    expect(quiet.errors).toHaveLength(0);
  });

  it('an AppError with a 5xx status is logged', async () => {
    const logger = capturingLogger();
    const res = await request(appThrowing(new AppError(503, 'BUSY_RETRY', 'busy'), logger)).get(
      '/x',
    );
    expect(res.status).toBe(503);
    expect(logger.errors).toHaveLength(1);
  });
});
