// /api/v1/auth (ARCHITECTURE §15, §16)
//   GET  /csrf    a CSRF token for the current session (or for signing in)
//   POST /login   e-mail + password -> session cookie, user, new CSRF token
//   POST /logout  ends all of the user's sessions, clears the cookie
//   GET  /me      the signed-in user (401 otherwise)
// Origin, JSON and CSRF checks for the two POSTs run before this router
// (middleware/requestSecurity.js).
import { Router } from 'express';
import { z } from 'zod';
import { ERROR_CODES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { parseInput } from '../lib/validate.js';
import { ANONYMOUS_BINDING, issueCsrfToken } from '../auth/csrf.js';
import { signSession } from '../auth/tokens.js';
import { auditLogin, authenticate, logout, toPublicUser } from '../auth/service.js';
import { requireAuth } from '../middleware/auth.js';

const loginSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .pipe(z.email({ error: 'email must be an e-mail address' })),
    // bcrypt reads at most 72 bytes; the upper bound only stops abuse.
    password: z.string().min(1, 'password is required').max(1024),
  })
  .strict();

const INVALID_CREDENTIALS = 'The e-mail address or password is incorrect.';

/** @param {{ prisma: object, auth: object }} deps */
export function authRouter({ prisma, auth }) {
  const router = Router();
  const { cookies } = auth;

  function sendCsrf(res, binding) {
    const token = issueCsrfToken(auth.csrfKey, binding);
    res.cookie(cookies.csrfName, token, cookies.csrf);
    return token;
  }

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store'); // tokens and identities are never cached
    next();
  });

  router.get('/csrf', (req, res) => {
    const csrfToken = sendCsrf(res, req.session ? req.session.jti : ANONYMOUS_BINDING);
    res.json({ csrfToken });
  });

  router.post('/login', async (req, res) => {
    const credentials = parseInput(loginSchema, req.body);
    const attempt = { ip: req.ip ?? 'unknown', email: credentials.email };
    const wait = auth.loginLimiter.retryAfter(attempt);
    if (wait > 0) {
      const err = new AppError(
        429,
        ERROR_CODES.RATE_LIMITED,
        'Too many failed sign-in attempts. Please wait and try again.',
      );
      err.retryAfterSeconds = wait;
      throw err;
    }
    const user = await authenticate(prisma, credentials);
    if (user === null) {
      auth.loginLimiter.fail(attempt);
      req.log?.warn({ event: 'auth.login_failed' }, 'failed sign-in');
      throw new AppError(401, ERROR_CODES.INVALID_CREDENTIALS, INVALID_CREDENTIALS);
    }
    auth.loginLimiter.succeed(attempt);
    const now = auth.now();
    const session = signSession(user, { secret: auth.jwtSecret, now });
    await auditLogin(prisma, user, { at: now, requestId: req.id });
    res.cookie(cookies.sessionName, session.token, cookies.session);
    const csrfToken = sendCsrf(res, session.jti); // rotated: bound to the new session
    res.json({ user: toPublicUser(user), csrfToken, expiresAt: session.expiresAt.toISOString() });
  });

  router.post('/logout', async (req, res) => {
    if (req.session) {
      await logout(prisma, {
        user: req.session.user,
        tokenVersion: req.session.claims.tv,
        at: auth.now(),
        requestId: req.id,
      });
    }
    res.clearCookie(cookies.sessionName, cookies.clear);
    const csrfToken = sendCsrf(res, ANONYMOUS_BINDING);
    res.json({ csrfToken });
  });

  router.get('/me', requireAuth({ auth }), (req, res) => {
    res.json({ user: toPublicUser(req.session.user) });
  });

  return router;
}
