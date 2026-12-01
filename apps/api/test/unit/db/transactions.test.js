import { describe, expect, it } from 'vitest';
import {
  LOCK_TIMEOUT,
  TRANSACTION_LIMITS,
  runConfigCommand,
  runPackageCommand,
  runSnapshotRead,
} from '../../../src/db/transactions.js';

// Input validation only: these checks run before any database call, so a
// client whose $transaction must never be reached is enough. Transaction
// behaviour itself is tested against PostgreSQL (test/integration/db).
const untouchable = {
  $connect() {},
  $transaction() {
    throw new Error('$transaction must not be reached');
  },
};
const actor = { id: '7d3c8a5e-2b1f-4c6d-9e8a-1f2b3c4d5e6f', role: 'ENGINEER' };
const now = new Date('2026-12-01T10:00:00.000Z');
const fn = async () => 'ok';

describe('runPackageCommand input validation', () => {
  const ok = { packageId: 1, actor, now };

  it.each([
    ['zero', 0],
    ['negative', -1],
    ['fraction', 1.5],
    ['beyond int32', 2_147_483_648],
    ['string', '1'],
    ['missing', undefined],
  ])('refuses packageId %s', async (_label, packageId) => {
    await expect(runPackageCommand(untouchable, { ...ok, packageId }, fn)).rejects.toThrow(
      /packageId must be a positive 32-bit integer/,
    );
  });

  it.each([
    ['missing actor', { actor: undefined }, /actor is required/],
    ['null actor', { actor: null }, /actor is required/],
    ['non-uuid id', { actor: { ...actor, id: 'user-1' } }, /actor.id must be a UUID/],
    ['unknown role', { actor: { ...actor, role: 'ROOT' } }, /actor.role/],
    ['string clock', { now: '2026-12-01' }, /now must be a valid Date/],
    ['invalid Date', { now: new Date('nope') }, /now must be a valid Date/],
    ['numeric requestId', { requestId: 42 }, /requestId must be a string/],
  ])('refuses %s', async (_label, change, message) => {
    await expect(runPackageCommand(untouchable, { ...ok, ...change }, fn)).rejects.toThrow(message);
  });

  it('refuses a missing fn and a transaction client (no nesting)', async () => {
    await expect(runPackageCommand(untouchable, ok)).rejects.toThrow(TypeError);
    const txClient = { $executeRaw() {}, $transaction() {} };
    await expect(runPackageCommand(txClient, ok, fn)).rejects.toThrow(/cannot be nested/);
    await expect(runPackageCommand(null, ok, fn)).rejects.toThrow(/root PrismaClient/);
  });

  it('accepts the largest int32 package id and passes the transaction options', async () => {
    let options;
    const prisma = {
      $connect() {},
      async $transaction(_body, given) {
        options = given;
        return 'done';
      },
    };
    await expect(
      runPackageCommand(prisma, { ...ok, packageId: 2_147_483_647, requestId: 'r-1' }, fn),
    ).resolves.toBe('done');
    expect(options).toEqual({ isolationLevel: 'ReadCommitted', ...TRANSACTION_LIMITS });
  });
});

describe('runConfigCommand and runSnapshotRead input validation', () => {
  it('validates the command context', async () => {
    await expect(runConfigCommand(untouchable, { actor, now: null }, fn)).rejects.toThrow(
      /now must be a valid Date/,
    );
    await expect(runConfigCommand(untouchable, undefined, fn)).rejects.toThrow(/actor is required/);
    await expect(runConfigCommand(untouchable, { actor, now }, 'fn')).rejects.toThrow(
      /fn must be a function/,
    );
  });

  it('requires a root client and a function', async () => {
    await expect(runSnapshotRead({}, fn)).rejects.toThrow(/root PrismaClient/);
    await expect(runSnapshotRead(untouchable)).rejects.toThrow(/fn must be a function/);
  });

  it('uses REPEATABLE READ for snapshots', async () => {
    const prisma = {
      $connect() {},
      async $transaction(_body, options) {
        return options.isolationLevel;
      },
    };
    await expect(runSnapshotRead(prisma, fn)).resolves.toBe('RepeatableRead');
  });

  it('maps errors thrown by the transaction through mapDbError', async () => {
    const lockTimeout = Object.assign(new Error('Raw query failed'), {
      code: 'P2010',
      meta: { driverAdapterError: { cause: { originalCode: '55P03', kind: 'postgres' } } },
    });
    const prisma = {
      $connect() {},
      async $transaction() {
        throw lockTimeout;
      },
    };
    await expect(runConfigCommand(prisma, { actor, now }, fn)).rejects.toMatchObject({
      status: 503,
      code: 'BUSY_RETRY',
      cause: lockTimeout,
    });
  });
});

describe('limits', () => {
  it('leaves room for two 5 s lock waits plus work', () => {
    expect(LOCK_TIMEOUT).toBe('5s');
    expect(TRANSACTION_LIMITS.timeout).toBeGreaterThan(2 * 5_000);
  });
});
