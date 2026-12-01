// Signed double-submit CSRF tokens (src/auth/csrf.js, ARCHITECTURE §15):
// v1.<nonce>.<mac>, MAC bound to the session jti (or "anonymous"), keyed
// with a key derived from the JWT secret.
import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ANONYMOUS_BINDING,
  deriveCsrfKey,
  issueCsrfToken,
  verifyCsrfToken,
} from '../../../src/auth/csrf.js';

const SECRET = 'unit-test-session-secret-0123456789abcdef';
const KEY = deriveCsrfKey(SECRET);
const JTI = randomUUID();

const ok = (token, binding = JTI, key = KEY) =>
  verifyCsrfToken(key, { header: token, cookie: token, binding });

describe('deriveCsrfKey', () => {
  it('is deterministic, 32 bytes, and differs from the JWT secret', () => {
    expect(deriveCsrfKey(SECRET).equals(KEY)).toBe(true);
    expect(KEY).toHaveLength(32);
    expect(KEY.toString('utf8')).not.toBe(SECRET);
  });

  it('gives different keys for different secrets', () => {
    expect(deriveCsrfKey(`${SECRET}x`).equals(KEY)).toBe(false);
  });
});

describe('issueCsrfToken', () => {
  it('has the v1.<22-char nonce>.<43-char mac> shape', () => {
    expect(issueCsrfToken(KEY, JTI)).toMatch(/^v1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
  });

  it('uses a fresh nonce each time', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => issueCsrfToken(KEY, JTI)));
    expect(tokens.size).toBe(50);
  });

  it('MAC is HMAC-SHA256(key, nonce + "." + binding)', () => {
    const token = issueCsrfToken(KEY, JTI);
    const [, nonce, mac] = token.split('.');
    expect(mac).toBe(createHmac('sha256', KEY).update(`${nonce}.${JTI}`).digest('base64url'));
  });
});

describe('verifyCsrfToken', () => {
  it('accepts a token whose header and cookie match and whose binding is right', () => {
    expect(ok(issueCsrfToken(KEY, JTI))).toBe(true);
    expect(ok(issueCsrfToken(KEY, ANONYMOUS_BINDING), ANONYMOUS_BINDING)).toBe(true);
  });

  it('refuses when the header differs from the cookie (both valid tokens)', () => {
    const a = issueCsrfToken(KEY, JTI);
    const b = issueCsrfToken(KEY, JTI);
    expect(verifyCsrfToken(KEY, { header: a, cookie: b, binding: JTI })).toBe(false);
  });

  it('refuses a token bound to another session', () => {
    expect(ok(issueCsrfToken(KEY, randomUUID()))).toBe(false);
  });

  it('refuses an anonymous token for a signed-in session, and vice versa', () => {
    expect(ok(issueCsrfToken(KEY, ANONYMOUS_BINDING), JTI)).toBe(false);
    expect(ok(issueCsrfToken(KEY, JTI), ANONYMOUS_BINDING)).toBe(false);
  });

  it('refuses a token made with another key', () => {
    const other = deriveCsrfKey('some-other-secret-0123456789abcdefghij');
    expect(ok(issueCsrfToken(other, JTI))).toBe(false);
  });

  it('refuses a missing header or a missing cookie', () => {
    const token = issueCsrfToken(KEY, JTI);
    expect(verifyCsrfToken(KEY, { cookie: token, binding: JTI })).toBe(false);
    expect(verifyCsrfToken(KEY, { header: token, binding: JTI })).toBe(false);
    expect(verifyCsrfToken(KEY, { binding: JTI })).toBe(false);
    expect(verifyCsrfToken(KEY, { header: '', cookie: '', binding: JTI })).toBe(false);
  });

  it('refuses non-string header or cookie', () => {
    const token = issueCsrfToken(KEY, JTI);
    expect(verifyCsrfToken(KEY, { header: [token], cookie: token, binding: JTI })).toBe(false);
    expect(verifyCsrfToken(KEY, { header: token, cookie: null, binding: JTI })).toBe(false);
  });

  describe('malformed tokens (identical in header and cookie)', () => {
    const token = issueCsrfToken(KEY, JTI);
    const [version, nonce, mac] = token.split('.');
    it.each([
      ['truncated MAC', `${version}.${nonce}.${mac.slice(0, -1)}`],
      ['truncated nonce', `${version}.${nonce.slice(1)}.${mac}`],
      ['missing MAC', `${version}.${nonce}`],
      ['extra segment', `${token}.extra`],
      ['leading segment', `x.${token}`],
      ['wrong version', `v2.${nonce}.${mac}`],
      ['no version', `${nonce}.${mac}`],
      ['MAC with padding', `${version}.${nonce}.${mac}=`],
      ['standard base64 characters', `${version}.${nonce}.${mac.slice(0, -1)}+`],
      ['whitespace around it', ` ${token} `],
      ['changed MAC character', `${version}.${nonce}.${mac[0] === 'A' ? 'B' : 'A'}${mac.slice(1)}`],
      [
        'changed nonce character',
        `${version}.${nonce[0] === 'A' ? 'B' : 'A'}${nonce.slice(1)}.${mac}`,
      ],
      ['garbage', 'not-a-token'],
    ])('refuses %s', (_label, bad) => {
      expect(ok(bad)).toBe(false);
    });
  });

  it('does not throw on non-ASCII input of the same length', () => {
    const token = issueCsrfToken(KEY, JTI);
    const weird = `${token.slice(0, -1)}é`;
    expect(() =>
      verifyCsrfToken(KEY, { header: weird, cookie: token, binding: JTI }),
    ).not.toThrow();
    expect(verifyCsrfToken(KEY, { header: weird, cookie: token, binding: JTI })).toBe(false);
    expect(ok(weird)).toBe(false);
  });
});
