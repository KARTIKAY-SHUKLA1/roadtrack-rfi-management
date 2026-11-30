import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const DB = 'postgresql://user:pass@localhost:5432/roadtrack';

describe('loadEnv', () => {
  it('applies defaults when only DATABASE_URL is given', () => {
    const env = loadEnv({ DATABASE_URL: DB });
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      PORT: 4000,
      LOG_LEVEL: 'info',
      DATABASE_URL: DB,
    });
  });

  it('coerces PORT from a string', () => {
    expect(loadEnv({ DATABASE_URL: DB, PORT: '8081' }).PORT).toBe(8081);
  });

  it('returns a frozen object', () => {
    expect(Object.isFrozen(loadEnv({ DATABASE_URL: DB }))).toBe(true);
  });

  it('fails fast when DATABASE_URL is missing', () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() => loadEnv({ DATABASE_URL: 'mysql://x' })).toThrow(/postgres/);
  });

  it('rejects an out-of-range PORT', () => {
    expect(() => loadEnv({ DATABASE_URL: DB, PORT: '70000' })).toThrow(/PORT/);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => loadEnv({ DATABASE_URL: DB, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });
});
