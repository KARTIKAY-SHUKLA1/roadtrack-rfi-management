// Session tokens (ARCHITECTURE §15): JWT, HS256 only, 8-hour expiry, claims
//   sub  user id (uuid)
//   role the user's role when the session started
//   tv   the user's token_version; logout increments it, ending all sessions
//   jti  a random session id; the CSRF token is bound to it (csrf.js)
// The token proves who signed in; the session middleware still re-checks the
// user row on every request (active, same role, same token_version).
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { ROLES } from '@roadtrack/shared';

export const SESSION_TTL_SECONDS = 8 * 60 * 60;
const ALGORITHM = 'HS256';

const claimsSchema = z
  .object({
    sub: z.uuid(),
    role: z.enum(Object.values(ROLES)),
    tv: z.number().int().min(0),
    jti: z.uuid(),
    iat: z.number().int(),
    exp: z.number().int(),
  })
  .strict();

/**
 * Signs a session token for a user.
 * @param {{ id: string, role: string, tokenVersion: number }} user
 * @param {{ secret: string, now?: Date }} options
 * @returns {{ token: string, jti: string, expiresAt: Date }}
 */
export function signSession(user, { secret, now = new Date() }) {
  const iat = Math.floor(now.getTime() / 1000);
  const jti = randomUUID();
  const payload = {
    sub: user.id,
    role: user.role,
    tv: user.tokenVersion,
    jti,
    iat,
    exp: iat + SESSION_TTL_SECONDS,
  };
  // jsonwebtoken keeps the payload's own iat (do NOT pass noTimestamp: it
  // deletes iat, and verifySession requires it).
  const token = jwt.sign(payload, secret, { algorithm: ALGORITHM });
  return { token, jti, expiresAt: new Date((iat + SESSION_TTL_SECONDS) * 1000) };
}

/**
 * Verifies a session token: signature (HS256 only, so `alg: none` and other
 * algorithms are refused), expiry, a lifetime of at most 8 hours, and the
 * exact claim set. Returns the claims, or null for ANY invalid token (the
 * caller treats the request as signed out; the reason is not exposed).
 * @param {string} token
 * @param {{ secret: string, now?: Date }} options
 */
export function verifySession(token, { secret, now = new Date() }) {
  if (typeof token !== 'string' || token === '' || token.length > 4096) return null;
  let decoded;
  try {
    decoded = jwt.verify(token, secret, {
      algorithms: [ALGORITHM],
      clockTimestamp: Math.floor(now.getTime() / 1000),
      maxAge: SESSION_TTL_SECONDS,
    });
  } catch {
    return null;
  }
  const parsed = claimsSchema.safeParse(decoded);
  if (!parsed.success) return null;
  if (parsed.data.exp - parsed.data.iat > SESSION_TTL_SECONDS) return null;
  return parsed.data;
}
