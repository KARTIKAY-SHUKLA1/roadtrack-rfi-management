import { deriveCsrfKey } from './csrf.js';
import { cookieSettings } from './cookies.js';
import { createLoginLimiter } from './rateLimit.js';

/**
 * Everything the authentication middleware and routes need, built once from
 * the validated environment (config/env.js).
 * @param {{ jwtSecret: string, production: boolean, allowedOrigins: ReadonlyArray<string>,
 *   loginLimiter?: object, now?: () => Date }} options
 *   now: the clock (injectable for tests); loginLimiter: injectable for tests
 */
export function createAuthConfig({ jwtSecret, production, allowedOrigins, loginLimiter, now }) {
  if (typeof jwtSecret !== 'string' || jwtSecret === '') {
    throw new TypeError('createAuthConfig: jwtSecret is required');
  }
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new TypeError('createAuthConfig: allowedOrigins is required');
  }
  return Object.freeze({
    jwtSecret,
    csrfKey: deriveCsrfKey(jwtSecret),
    production: production === true,
    cookies: cookieSettings({ production: production === true }),
    allowedOrigins: Object.freeze([...allowedOrigins]),
    loginLimiter: loginLimiter ?? createLoginLimiter(),
    now: now ?? (() => new Date()),
  });
}
