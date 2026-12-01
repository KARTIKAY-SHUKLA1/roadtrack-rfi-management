// Session middleware (ARCHITECTURE §15).
//
// sessionContext  runs on every request: reads the cookies, verifies the
//                 session JWT and re-checks the user row. Sets req.session to
//                 { jti, user, actor, claims } or null. An invalid or revoked
//                 session is treated as "not signed in"; it is never an error
//                 by itself (public routes such as login keep working).
// requireAuth     401 UNAUTHENTICATED without a valid session.
// requireRole     403 FORBIDDEN_ROLE for a signed-in user of another role.
//
// Authentication (who you are) is decided here; authorisation for RFI
// actions stays in the domain (state machine, access.js).
import { ERROR_CODES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { parseCookies } from '../auth/cookies.js';
import { verifySession } from '../auth/tokens.js';
import { loadSessionUser, toActor } from '../auth/service.js';

/** @param {{ prisma: object, auth: object }} deps */
export function sessionContext({ prisma, auth }) {
  return async (req, _res, next) => {
    req.cookies = parseCookies(req.get('cookie'));
    req.session = null;
    const token = req.cookies[auth.cookies.sessionName];
    if (token === undefined) return next();
    req.hadSessionCookie = true;
    const claims = verifySession(token, { secret: auth.jwtSecret, now: auth.now() });
    if (claims === null) return next();
    const user = await loadSessionUser(prisma, claims); // database errors -> 500
    if (user === null) return next();
    req.session = Object.freeze({ jti: claims.jti, claims, user, actor: toActor(user) });
    return next();
  };
}

const UNAUTHENTICATED_MESSAGE = 'You are not signed in, or your session has ended.';

/** 401 unless the request carries a valid session. */
export function requireAuth({ auth }) {
  return (req, res, next) => {
    if (req.session) return next();
    // A stale or revoked cookie is removed so the browser stops sending it.
    if (req.hadSessionCookie) res.clearCookie(auth.cookies.sessionName, auth.cookies.clear);
    return next(new AppError(401, ERROR_CODES.UNAUTHENTICATED, UNAUTHENTICATED_MESSAGE));
  };
}

/**
 * Requires a signed-in user with one of `roles` (FORBIDDEN_ROLE otherwise).
 * Use after requireAuth.
 * @param {...string} roles values of ROLES
 */
export function requireRole(...roles) {
  if (roles.length === 0) throw new TypeError('requireRole needs at least one role');
  return (req, _res, next) => {
    if (!req.session) {
      return next(new AppError(401, ERROR_CODES.UNAUTHENTICATED, UNAUTHENTICATED_MESSAGE));
    }
    if (!roles.includes(req.session.user.role)) {
      return next(
        new AppError(403, ERROR_CODES.FORBIDDEN_ROLE, 'Your role does not allow this action.'),
      );
    }
    return next();
  };
}
