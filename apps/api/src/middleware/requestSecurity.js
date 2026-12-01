// Write protection (ARCHITECTURE §15 "CSRF"), applied to every state-changing
// request (any method other than GET, HEAD, OPTIONS), including login:
//   1. originCheck   Origin (or, if absent, Referer) must be an allowed origin;
//                    a write with neither is refused
//   2. jsonOnly      Content-Type must be application/json (HTML forms cannot
//                    send it cross-site without a CORS preflight)
//   3. csrfCheck     signed double-submit token (auth/csrf.js), bound to the
//                    current session (or "anonymous" before login)
// SameSite=Strict cookies are the fourth layer. All refusals are 403/415 with
// the standard error envelope. Origin and Content-Type are checked before the
// body is parsed; the JSON body is parsed (100 kb limit) before the CSRF
// check, so a malformed body from an allowed origin gets 400 INVALID_JSON.
// No route runs before all three checks pass.
import { ERROR_CODES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { ANONYMOUS_BINDING, verifyCsrfToken } from '../auth/csrf.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const isWrite = (req) => !SAFE_METHODS.has(req.method);

function requestOrigin(req) {
  const origin = req.get('origin');
  if (origin !== undefined) return origin; // may be the literal "null": refused below
  const referer = req.get('referer');
  if (referer === undefined) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return 'null';
  }
}

/** @param {ReadonlyArray<string>} allowedOrigins */
export function originCheck(allowedOrigins) {
  const allowed = new Set(allowedOrigins);
  return (req, _res, next) => {
    if (!isWrite(req)) return next();
    const origin = requestOrigin(req);
    if (origin !== undefined && allowed.has(origin)) return next();
    return next(
      new AppError(
        403,
        ERROR_CODES.ORIGIN_NOT_ALLOWED,
        origin === undefined
          ? 'Write requests must come from the RoadTrack web application (Origin missing).'
          : 'Write requests must come from the RoadTrack web application.',
      ),
    );
  };
}

export function jsonOnly() {
  return (req, _res, next) => {
    if (!isWrite(req)) return next();
    const type = (req.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (type === 'application/json') return next();
    return next(
      new AppError(
        415,
        ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
        'Write requests must send a JSON body (Content-Type: application/json).',
      ),
    );
  };
}

/** Needs req.cookies and req.session (sessionContext runs first). */
export function csrfCheck({ auth }) {
  return (req, _res, next) => {
    if (!isWrite(req)) return next();
    const ok = verifyCsrfToken(auth.csrfKey, {
      header: req.get('x-csrf-token'),
      cookie: req.cookies[auth.cookies.csrfName],
      binding: req.session ? req.session.jti : ANONYMOUS_BINDING,
    });
    if (ok) return next();
    return next(
      new AppError(
        403,
        ERROR_CODES.CSRF_TOKEN_INVALID,
        'The security token is missing or out of date. Reload the page and try again.',
      ),
    );
  };
}
