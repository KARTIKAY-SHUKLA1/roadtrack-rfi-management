// Session tokens (src/auth/tokens.js, ARCHITECTURE §15): HS256 only, 8-hour
// lifetime, exactly the claims sub, role, tv, jti, iat, exp. Any invalid
// token verifies to null.
import { createHmac, generateKeyPairSync, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { SESSION_TTL_SECONDS, signSession, verifySession } from '../../../src/auth/tokens.js';

const SECRET = 'unit-test-session-secret-0123456789abcdef';
const OTHER_SECRET = 'another-secret-entirely-0123456789abcdefgh';
const NOW = new Date('2026-11-20T10:00:00.000Z');
const NOW_S = Math.floor(NOW.getTime() / 1000);
const at = (seconds) => new Date((NOW_S + seconds) * 1000);

const user = { id: randomUUID(), role: 'ENGINEER', tokenVersion: 3 };

/** A complete, valid claim set (signed raw with jsonwebtoken in the tests). */
const validClaims = (overrides = {}) => ({
  sub: user.id,
  role: 'ENGINEER',
  tv: 3,
  jti: randomUUID(),
  iat: NOW_S,
  exp: NOW_S + SESSION_TTL_SECONDS,
  ...overrides,
});
const rawSign = (payload, options = {}) =>
  jwt.sign(payload, SECRET, { algorithm: 'HS256', ...options });
const verify = (token, now = NOW) => verifySession(token, { secret: SECRET, now });

const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** HS256 by hand, for payloads jsonwebtoken refuses to sign (e.g. a string iat). */
function handSign(payload, secret = SECRET) {
  const input = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}`;
  return `${input}.${createHmac('sha256', secret).update(input).digest('base64url')}`;
}

describe('signSession / verifySession round trip', () => {
  it('the session lifetime is 8 hours', () => {
    expect(SESSION_TTL_SECONDS).toBe(8 * 60 * 60);
  });

  it('signs exactly the documented claims and verifies them back', () => {
    const { token, jti, expiresAt } = signSession(user, { secret: SECRET, now: NOW });
    const claims = verify(token);
    expect(claims).toEqual({
      sub: user.id,
      role: 'ENGINEER',
      tv: 3,
      jti,
      iat: NOW_S,
      exp: NOW_S + 8 * 3600,
    });
    expect(Object.keys(claims).sort()).toEqual(['exp', 'iat', 'jti', 'role', 'sub', 'tv']);
    expect(expiresAt.toISOString()).toBe('2026-11-20T18:00:00.000Z');
    expect(jti).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('uses HS256 in the header', () => {
    const { token } = signSession(user, { secret: SECRET, now: NOW });
    expect(jwt.decode(token, { complete: true }).header).toEqual({ alg: 'HS256', typ: 'JWT' });
  });

  it('gives every session a different jti', () => {
    const a = signSession(user, { secret: SECRET, now: NOW });
    const b = signSession(user, { secret: SECRET, now: NOW });
    expect(a.jti).not.toBe(b.jti);
    expect(a.token).not.toBe(b.token);
  });

  it('accepts a token tv of 0', () => {
    const { token } = signSession({ ...user, tokenVersion: 0 }, { secret: SECRET, now: NOW });
    expect(verify(token).tv).toBe(0);
  });
});

describe('verifySession: expiry', () => {
  const { token } = signSession(user, { secret: SECRET, now: NOW });

  it('is valid one second before expiry', () => {
    expect(verify(token, at(SESSION_TTL_SECONDS - 1))).not.toBeNull();
  });

  it('is refused at the expiry instant and after it', () => {
    expect(verify(token, at(SESSION_TTL_SECONDS))).toBeNull();
    expect(verify(token, at(SESSION_TTL_SECONDS + 1))).toBeNull();
    expect(verify(token, at(30 * 24 * 3600))).toBeNull();
  });

  it('is refused when verified with the default (real) clock long after it was issued', () => {
    const old = signSession(user, { secret: SECRET, now: new Date('2020-01-01T00:00:00Z') });
    expect(verifySession(old.token, { secret: SECRET })).toBeNull();
  });
});

describe('verifySession: signature and algorithm', () => {
  it('refuses a token signed with another secret', () => {
    const { token } = signSession(user, { secret: OTHER_SECRET, now: NOW });
    expect(verify(token)).toBeNull();
  });

  it('refuses a token whose payload was changed (signature kept)', () => {
    const { token } = signSession(user, { secret: SECRET, now: NOW });
    const [header, , signature] = token.split('.');
    const forged = b64url({ ...jwt.decode(token), role: 'ADMIN' });
    expect(verify(`${header}.${forged}.${signature}`)).toBeNull();
  });

  it('refuses a token whose signature was changed', () => {
    const { token } = signSession(user, { secret: SECRET, now: NOW });
    const [header, payload, signature] = token.split('.');
    const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
    expect(verify(`${header}.${payload}.${flipped}`)).toBeNull();
    expect(verify(`${header}.${payload}.`)).toBeNull();
    expect(verify(`${header}.${payload}`)).toBeNull();
  });

  it('refuses an unsigned "alg: none" token (with or without a trailing dot)', () => {
    const header = b64url({ alg: 'none', typ: 'JWT' });
    const payload = b64url(validClaims());
    expect(verify(`${header}.${payload}.`)).toBeNull();
    expect(verify(`${header}.${payload}`)).toBeNull();
    // jsonwebtoken's own "none" signing
    expect(verify(jwt.sign(validClaims(), null, { algorithm: 'none' }))).toBeNull();
  });

  it('refuses HS512 and HS384 tokens signed with the right secret', () => {
    expect(verify(rawSign(validClaims(), { algorithm: 'HS512' }))).toBeNull();
    expect(verify(rawSign(validClaims(), { algorithm: 'HS384' }))).toBeNull();
  });

  it('refuses an RS256 token', () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const token = jwt.sign(validClaims(), privateKey, { algorithm: 'RS256' });
    expect(verify(token)).toBeNull();
  });

  it('accepts a raw HS256 token with the exact claim set (control for the cases below)', () => {
    const claims = validClaims();
    expect(verify(rawSign(claims))).toEqual(claims);
  });
});

describe('verifySession: claim set', () => {
  it.each(['sub', 'role', 'tv', 'jti'])('refuses a token without %s', (name) => {
    const claims = validClaims();
    delete claims[name];
    expect(verify(rawSign(claims))).toBeNull();
  });

  it('refuses a token without iat', () => {
    const { iat: _iat, ...claims } = validClaims();
    expect(verify(rawSign(claims, { noTimestamp: true }))).toBeNull();
  });

  it('refuses a token without exp', () => {
    const { exp: _exp, ...claims } = validClaims();
    expect(verify(rawSign(claims))).toBeNull();
  });

  it.each([
    ['an extra custom claim', { admin: true }],
    ['a companyId claim', { companyId: 1 }],
    ['nbf', { nbf: NOW_S - 10 }],
    ['aud', { aud: 'roadtrack' }],
    ['iss', { iss: 'roadtrack' }],
  ])('refuses %s', (_label, extra) => {
    expect(verify(rawSign(validClaims(extra)))).toBeNull();
  });

  it.each([
    ['sub not a uuid', { sub: 'admin' }],
    ['sub a number', { sub: 1 }],
    ['unknown role', { role: 'SUPERUSER' }],
    ['lower-case role', { role: 'admin' }],
    ['tv as a string', { tv: '3' }],
    ['negative tv', { tv: -1 }],
    ['fractional tv', { tv: 1.5 }],
    ['null tv', { tv: null }],
    ['jti not a uuid', { jti: 'abc' }],
    ['fractional exp', { exp: NOW_S + 100.5 }],
  ])('refuses %s', (_label, override) => {
    expect(verify(rawSign(validClaims(override)))).toBeNull();
  });

  it('accepts a hand-signed token with valid claims (control for the hand-signed cases)', () => {
    const claims = validClaims();
    expect(verify(handSign(claims))).toEqual(claims);
  });

  it.each([
    ['iat as a string', { iat: String(NOW_S) }],
    ['exp as a string', { exp: String(NOW_S + 60) }],
    ['iat as a fraction', { iat: NOW_S + 0.5 }],
  ])('refuses %s (hand-signed)', (_label, override) => {
    expect(verify(handSign(validClaims(override)))).toBeNull();
  });

  it('refuses a lifetime longer than 8 hours even before it expires', () => {
    const claims = validClaims({ exp: NOW_S + SESSION_TTL_SECONDS + 1 });
    expect(verify(rawSign(claims))).toBeNull();
    const day = validClaims({ exp: NOW_S + 24 * 3600 });
    expect(verify(rawSign(day))).toBeNull();
  });

  it('refuses a token issued more than 8 hours ago even if exp is later', () => {
    const claims = validClaims({ iat: NOW_S - SESSION_TTL_SECONDS - 5, exp: NOW_S + 60 });
    expect(verify(rawSign(claims))).toBeNull();
  });

  it('accepts a lifetime of exactly 8 hours and a shorter one', () => {
    expect(verify(rawSign(validClaims({ exp: NOW_S + SESSION_TTL_SECONDS })))).not.toBeNull();
    expect(verify(rawSign(validClaims({ exp: NOW_S + 60 })))).not.toBeNull();
  });

  it('refuses a token whose payload is not a JSON object', () => {
    expect(verify(jwt.sign('just-a-string', SECRET, { algorithm: 'HS256' }))).toBeNull();
  });
});

describe('verifySession: input shape', () => {
  it.each([
    ['empty string', ''],
    ['undefined', undefined],
    ['null', null],
    ['a number', 42],
    ['an object', {}],
    ['an array', ['a.b.c']],
    ['garbage', 'not-a-jwt'],
    ['three empty segments', '..'],
  ])('returns null for %s', (_label, token) => {
    expect(verify(token)).toBeNull();
  });

  it('returns null for a token longer than 4096 characters, even with a valid signature', () => {
    const big = rawSign(validClaims(), {
      header: { alg: 'HS256', typ: 'JWT', pad: 'x'.repeat(5000) },
    });
    expect(big.length).toBeGreaterThan(4096);
    expect(verify(big)).toBeNull();
  });

  it('returns null for a 4097-character string', () => {
    expect(verify('a'.repeat(4097))).toBeNull();
  });
});
