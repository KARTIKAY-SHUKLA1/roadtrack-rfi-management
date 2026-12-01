// Signed double-submit CSRF tokens (ARCHITECTURE §15, DEC-26).
//
// A token is  v1.<nonce>.<mac>  with  mac = HMAC-SHA256(csrfKey, nonce + "." + binding)
//   binding  the session's jti when signed in, "anonymous" otherwise (login)
//   csrfKey  derived from JWT_SECRET with a fixed label, so it is a different
//            key from the one that signs sessions
//
// The server sends the token twice: in an HttpOnly cookie and in the JSON
// body of GET /auth/csrf (and of login). The SPA keeps the body copy in
// memory and echoes it in the X-CSRF-Token header of every write. A write is
// accepted only when header and cookie are identical AND the MAC is valid for
// the current session. A cross-site page can neither read the token (no CORS,
// HttpOnly cookie) nor plant a valid one (SameSite=Strict, __Host- prefix in
// production, MAC bound to the victim's session).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const ANONYMOUS_BINDING = 'anonymous';
const VERSION = 'v1';
const TOKEN = /^v1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

/** Derives the CSRF key from the JWT secret (one secret to configure). */
export function deriveCsrfKey(jwtSecret) {
  return createHmac('sha256', jwtSecret).update('roadtrack:csrf:v1').digest();
}

function mac(key, nonce, binding) {
  return createHmac('sha256', key).update(`${nonce}.${binding}`).digest('base64url');
}

/** Issues a new token bound to `binding` (a session jti or ANONYMOUS_BINDING). */
export function issueCsrfToken(key, binding) {
  const nonce = randomBytes(16).toString('base64url');
  return `${VERSION}.${nonce}.${mac(key, nonce, binding)}`;
}

function sameString(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * True when the header token equals the cookie token and carries a valid
 * MAC for `binding`.
 * @param {Buffer} key
 * @param {{ header?: string, cookie?: string, binding: string }} input
 */
export function verifyCsrfToken(key, { header, cookie, binding }) {
  if (typeof header !== 'string' || typeof cookie !== 'string') return false;
  if (!sameString(header, cookie)) return false;
  const match = TOKEN.exec(header);
  if (!match) return false;
  return sameString(match[2], mac(key, match[1], binding));
}
