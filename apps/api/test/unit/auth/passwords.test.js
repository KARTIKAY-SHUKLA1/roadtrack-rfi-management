// Password hashing (src/auth/passwords.js): bcrypt cost 12. Hashes in these
// tests are made at cost 4 (compare reads the cost from the hash), except one
// cost-12 hash to check hashPassword.
import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BCRYPT_COST, hashPassword, verifyPassword } from '../../../src/auth/passwords.js';

const PASSWORD = 'correct horse battery staple';
const CHEAP_HASH = bcrypt.hashSync(PASSWORD, 4);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('hashPassword', () => {
  it('produces a cost-12 bcrypt hash that verifies', async () => {
    expect(BCRYPT_COST).toBe(12);
    const hash = await hashPassword(PASSWORD);
    expect(hash).toMatch(/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/);
    expect(hash).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
  });
});

describe('verifyPassword', () => {
  it('true for the right password', async () => {
    expect(await verifyPassword(PASSWORD, CHEAP_HASH)).toBe(true);
  });

  it('false for a wrong password, a case change and an empty password', async () => {
    expect(await verifyPassword('wrong', CHEAP_HASH)).toBe(false);
    expect(await verifyPassword(PASSWORD.toUpperCase(), CHEAP_HASH)).toBe(false);
    expect(await verifyPassword('', CHEAP_HASH)).toBe(false);
  });

  it('a null hash (unknown account) still runs a bcrypt comparison and returns false', async () => {
    const compare = vi.spyOn(bcrypt, 'compare');
    expect(await verifyPassword(PASSWORD, null)).toBe(false);
    expect(compare).toHaveBeenCalledTimes(1);
    // against a real cost-12 hash, so the timing matches a real account
    expect(compare.mock.calls[0][1]).toMatch(/^\$2[aby]\$12\$/);
  });

  it('an empty or non-string hash is treated like an unknown account', async () => {
    const compare = vi.spyOn(bcrypt, 'compare');
    expect(await verifyPassword(PASSWORD, '')).toBe(false);
    expect(await verifyPassword(PASSWORD, undefined)).toBe(false);
    expect(await verifyPassword(PASSWORD, 42)).toBe(false);
    expect(compare).toHaveBeenCalledTimes(3);
  });

  it('the dummy hash never matches, whatever the password', async () => {
    for (const guess of ['', 'roadtrack-dummy-', 'roadtrack-dev-only', PASSWORD]) {
      expect(await verifyPassword(guess, null)).toBe(false);
    }
  });

  it.each([
    ['plain text', PASSWORD],
    ['truncated hash', CHEAP_HASH.slice(0, 20)],
    ['wrong prefix', CHEAP_HASH.replace(/^\$2[aby]\$/, '$9z$')],
    ['garbage', 'not-a-hash-at-all'],
  ])('a malformed stored hash (%s) never authenticates and does not throw', async (_l, hash) => {
    await expect(verifyPassword(PASSWORD, hash)).resolves.toBe(false);
  });
});
