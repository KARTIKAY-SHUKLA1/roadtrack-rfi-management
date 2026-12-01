// Cookie names and attributes (ARCHITECTURE §15, DEC-27).
//
// Production: __Host-rt_session and __Host-rt_csrf. The __Host- prefix makes
// the browser require Secure, Path=/ and no Domain, so no other host or
// subdomain can set or overwrite them.
// Development and tests (plain http://localhost): rt_session and rt_csrf
// without Secure, because the __Host- prefix requires it.
// Both cookies are HttpOnly and SameSite=Strict in every environment.
import { SESSION_TTL_SECONDS } from './tokens.js';

/** @param {{ production: boolean }} options */
export function cookieSettings({ production }) {
  const prefix = production ? '__Host-' : '';
  const base = { httpOnly: true, sameSite: 'strict', secure: production, path: '/' };
  return Object.freeze({
    sessionName: `${prefix}rt_session`,
    csrfName: `${prefix}rt_csrf`,
    session: Object.freeze({ ...base, maxAge: SESSION_TTL_SECONDS * 1000 }),
    // The CSRF cookie lives as long as a session can.
    csrf: Object.freeze({ ...base, maxAge: SESSION_TTL_SECONDS * 1000 }),
    clear: Object.freeze({ ...base }),
  });
}

/**
 * Parses a Cookie header into a plain map. Malformed pairs are skipped; for a
 * repeated name the first value wins (the most specific cookie, RFC 6265).
 * @param {string | undefined} header
 * @returns {Record<string, string>}
 */
export function parseCookies(header) {
  const cookies = Object.create(null);
  if (typeof header !== 'string' || header === '') return cookies;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1);
    }
    if (name === '' || name in cookies) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      // not valid percent-encoding: ignore this cookie
    }
  }
  return cookies;
}
