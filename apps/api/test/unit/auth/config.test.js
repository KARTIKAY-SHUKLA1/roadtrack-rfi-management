// createAuthConfig (src/auth/config.js): the object the auth middleware and
// routes read. Environment parsing itself is covered by test/unit/env.test.js.
import { describe, expect, it } from 'vitest';
import { createAuthConfig } from '../../../src/auth/config.js';
import { deriveCsrfKey } from '../../../src/auth/csrf.js';

const SECRET = 'unit-test-session-secret-0123456789abcdef';
const ORIGINS = ['http://localhost:8080'];

describe('createAuthConfig', () => {
  it('requires a JWT secret', () => {
    for (const jwtSecret of [undefined, null, '', 123]) {
      expect(() => createAuthConfig({ jwtSecret, allowedOrigins: ORIGINS })).toThrow(TypeError);
    }
  });

  it('requires at least one allowed origin', () => {
    for (const allowedOrigins of [undefined, null, [], 'http://localhost:8080']) {
      expect(() => createAuthConfig({ jwtSecret: SECRET, allowedOrigins })).toThrow(TypeError);
    }
  });

  it('derives the CSRF key from the secret', () => {
    const auth = createAuthConfig({ jwtSecret: SECRET, allowedOrigins: ORIGINS });
    expect(auth.csrfKey.equals(deriveCsrfKey(SECRET))).toBe(true);
  });

  it('is production only for production === true', () => {
    for (const production of [undefined, false, 'true', 1]) {
      const auth = createAuthConfig({ jwtSecret: SECRET, allowedOrigins: ORIGINS, production });
      expect(auth.production).toBe(false);
      expect(auth.cookies.sessionName).toBe('rt_session');
    }
    const prod = createAuthConfig({ jwtSecret: SECRET, allowedOrigins: ORIGINS, production: true });
    expect(prod.production).toBe(true);
    expect(prod.cookies.sessionName).toBe('__Host-rt_session');
    expect(prod.cookies.session.secure).toBe(true);
  });

  it('is frozen and copies the origin list', () => {
    const origins = ['http://localhost:8080'];
    const auth = createAuthConfig({ jwtSecret: SECRET, allowedOrigins: origins });
    origins.push('https://evil.example');
    expect(auth.allowedOrigins).toEqual(['http://localhost:8080']);
    expect(Object.isFrozen(auth)).toBe(true);
    expect(Object.isFrozen(auth.allowedOrigins)).toBe(true);
  });

  it('uses the injected clock and limiter, or real defaults', () => {
    const fixed = new Date('2026-11-01T00:00:00Z');
    const limiter = { retryAfter: () => 0, fail() {}, succeed() {} };
    const auth = createAuthConfig({
      jwtSecret: SECRET,
      allowedOrigins: ORIGINS,
      now: () => fixed,
      loginLimiter: limiter,
    });
    expect(auth.now()).toBe(fixed);
    expect(auth.loginLimiter).toBe(limiter);

    const plain = createAuthConfig({ jwtSecret: SECRET, allowedOrigins: ORIGINS });
    expect(Math.abs(plain.now().getTime() - Date.now())).toBeLessThan(5000);
    expect(plain.loginLimiter.retryAfter({ ip: '1.2.3.4', email: 'a@b.c' })).toBe(0);
  });

  it('gives every config its own limiter', () => {
    const a = createAuthConfig({ jwtSecret: SECRET, allowedOrigins: ORIGINS });
    const b = createAuthConfig({ jwtSecret: SECRET, allowedOrigins: ORIGINS });
    expect(a.loginLimiter).not.toBe(b.loginLimiter);
  });
});
