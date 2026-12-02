import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const DB = 'postgresql://user:pass@localhost:5432/roadtrack';
const SECRET = 'unit-test-secret-0123456789abcdefghijklmnop';
const base = { DATABASE_URL: DB, JWT_SECRET: SECRET };

describe('loadEnv', () => {
  it('applies defaults when only DATABASE_URL and JWT_SECRET are given', () => {
    const env = loadEnv(base);
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      PORT: 4000,
      LOG_LEVEL: 'info',
      DATABASE_URL: DB,
    });
  });

  it('coerces PORT from a string', () => {
    expect(loadEnv({ ...base, PORT: '8081' }).PORT).toBe(8081);
  });

  it('returns a frozen object', () => {
    expect(Object.isFrozen(loadEnv(base))).toBe(true);
  });

  it('fails fast when DATABASE_URL is missing', () => {
    expect(() => loadEnv({ JWT_SECRET: SECRET })).toThrow(/DATABASE_URL/);
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() => loadEnv({ ...base, DATABASE_URL: 'mysql://x' })).toThrow(/postgres/);
  });

  it('rejects an out-of-range PORT', () => {
    expect(() => loadEnv({ ...base, PORT: '70000' })).toThrow(/PORT/);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });
});

describe('loadEnv: JWT secret and origins (ARCHITECTURE §15, M3)', () => {
  const STRONG = 'Zq8#pL2v!Rk9@wX4$mN7^tB1&cH6*yJ3';
  const production = {
    ...base,
    NODE_ENV: 'production',
    JWT_SECRET: STRONG,
    ALLOWED_ORIGINS: 'https://roadtrack.example.org',
  };

  it('requires JWT_SECRET', () => {
    expect(() => loadEnv({ DATABASE_URL: DB })).toThrow(/JWT_SECRET is required/);
  });

  it('requires at least 32 bytes in every environment', () => {
    expect(() => loadEnv({ ...base, JWT_SECRET: 'x'.repeat(31) })).toThrow(/at least 32 bytes/);
    expect(loadEnv({ ...base, JWT_SECRET: 'x'.repeat(32) }).JWT_SECRET).toHaveLength(32);
    // multi-byte characters count as bytes, not characters
    expect(loadEnv({ ...base, JWT_SECRET: 'é'.repeat(16) }).JWT_SECRET).toBe('é'.repeat(16));
  });

  it('never includes the secret value in the error message', () => {
    let message = '';
    try {
      loadEnv({ ...production, JWT_SECRET: 'roadtrack-dev-only-jwt-secret-not-for-production' });
    } catch (err) {
      message = err.message;
    }
    expect(message).toMatch(/JWT_SECRET/);
    expect(message).not.toContain('roadtrack-dev-only-jwt-secret-not-for-production');
  });

  it('defaults ALLOWED_ORIGINS to the local nginx and Vite origins outside production', () => {
    expect(loadEnv(base).ALLOWED_ORIGINS).toEqual([
      'http://localhost:8080',
      'http://localhost:5173',
    ]);
  });

  it('parses, trims and normalises ALLOWED_ORIGINS', () => {
    const env = loadEnv({
      ...base,
      ALLOWED_ORIGINS: ' http://localhost:3000/ , https://A.example.org ',
    });
    expect(env.ALLOWED_ORIGINS).toEqual(['http://localhost:3000', 'https://a.example.org']);
    expect(Object.isFrozen(env.ALLOWED_ORIGINS)).toBe(true);
  });

  it.each([
    ['not a url'],
    ['ftp://example.org'],
    ['https://example.org/path'],
    ['https://example.org?x=1'],
  ])('rejects %s as an origin', (origin) => {
    expect(() => loadEnv({ ...base, ALLOWED_ORIGINS: origin })).toThrow(/ALLOWED_ORIGINS/);
  });

  it('accepts a strong secret and https origins in production', () => {
    const env = loadEnv(production);
    expect(env.NODE_ENV).toBe('production');
    expect(env.ALLOWED_ORIGINS).toEqual(['https://roadtrack.example.org']);
  });

  it('requires ALLOWED_ORIGINS in production', () => {
    const { ALLOWED_ORIGINS: _omit, ...withoutOrigins } = production;
    expect(() => loadEnv(withoutOrigins)).toThrow(/ALLOWED_ORIGINS is required in production/);
    expect(() => loadEnv({ ...production, ALLOWED_ORIGINS: ' , ' })).toThrow(/ALLOWED_ORIGINS/);
  });

  it('refuses http origins in production', () => {
    expect(() =>
      loadEnv({ ...production, ALLOWED_ORIGINS: 'http://roadtrack.example.org' }),
    ).toThrow(/must use https/);
  });

  it.each([
    ['the Compose default', 'roadtrack-dev-only-jwt-secret-not-for-production'],
    ['the .env.example placeholder', 'change_me_to_a_random_string_of_at_least_32_bytes'],
    ['a change-me value', 'CHANGEME-please-0123456789-abcdefghij'],
    ['a placeholder', 'placeholder-0123456789-abcdefghijklmnop'],
  ])('refuses %s as the production secret', (_label, secret) => {
    expect(() => loadEnv({ ...production, JWT_SECRET: secret })).toThrow(
      /development default or placeholder/,
    );
  });

  it('refuses a low-variety production secret', () => {
    expect(() => loadEnv({ ...production, JWT_SECRET: 'ab'.repeat(20) })).toThrow(
      /too little variety/,
    );
  });

  it('allows the development default outside production', () => {
    const env = loadEnv({
      ...base,
      JWT_SECRET: 'roadtrack-dev-only-jwt-secret-not-for-production',
    });
    expect(env.NODE_ENV).toBe('development');
  });
});

describe('loadEnv: TRUST_PROXY (deployment behind other proxies)', () => {
  it('defaults to the nginx hop and accepts a hop count or a list', () => {
    expect(loadEnv(base).TRUST_PROXY).toBe('loopback, uniquelocal');
    expect(loadEnv({ ...base, TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
    expect(loadEnv({ ...base, TRUST_PROXY: 'loopback, 10.0.0.0/8' }).TRUST_PROXY).toBe(
      'loopback, 10.0.0.0/8',
    );
  });
});
