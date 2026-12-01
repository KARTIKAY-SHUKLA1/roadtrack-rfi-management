// Password hashing (ARCHITECTURE §15): bcrypt, cost 12 (bcryptjs, pure
// JavaScript, the same library the seed uses).
import bcrypt from 'bcryptjs';

export const BCRYPT_COST = 12;

let dummyHash;

/**
 * A valid hash of a random value, computed once. Login compares unknown or
 * inactive accounts against it, so every failed login costs one bcrypt
 * comparison and response times do not reveal which e-mails exist.
 */
async function getDummyHash() {
  dummyHash ??= bcrypt.hash(`roadtrack-dummy-${Math.random()}-${Date.now()}`, BCRYPT_COST);
  return dummyHash;
}

/** Hashes a new password (bcrypt, cost 12). */
export function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_COST);
}

/**
 * Compares a password with a stored hash. Pass `hash = null` for an unknown
 * account: the comparison still runs (against the dummy hash) and fails.
 * @param {string} password
 * @param {string | null} hash
 * @returns {Promise<boolean>}
 */
export async function verifyPassword(password, hash) {
  if (typeof hash !== 'string' || hash === '') {
    await bcrypt.compare(password, await getDummyHash());
    return false;
  }
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false; // a malformed stored hash never authenticates
  }
}
