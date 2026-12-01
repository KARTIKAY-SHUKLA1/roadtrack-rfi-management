// Transaction helpers (ARCHITECTURE §13). Every database access of the API
// goes through exactly one of these three helpers:
//
// runPackageCommand — any write to RFI or coverage data of ONE package
//   (create/edit draft, submit, schedule, inspect, approve, partial approve,
//   reject, revise, revoke, flag clear/revoke). READ COMMITTED, plus
//     config lock (0,0) SHARED  → admin rule changes cannot interleave,
//     package lock (1,pkg) EXCLUSIVE → commands on one package run one at a
//       time, so rules that read OTHER rows (overlap, lower layer certified)
//       cannot suffer write skew; commands on other packages run in parallel.
//   The lock order is fixed (config → one package → rows), so no deadlocks.
//   It also sets the command context (roadtrack.actor_id, command_at,
//   request_id) that the database triggers read for status history and the
//   DB7 lock assertion (which refuses coverage writes made without the lock).
//
// runSnapshotRead — dashboards and read models that read several fact
//   tables (progress, strip, planned vs actual, stuck stretches, revocation
//   impact). REPEATABLE READ, READ ONLY: every query in `fn` sees one
//   consistent snapshot, takes no locks and never blocks a command.
//
// runConfigCommand — admin changes to rules every command depends on
//   (layers, packages, engineer assignments). Takes the config lock
//   EXCLUSIVELY, so it waits for running package commands to finish and
//   blocks new ones until it commits.
//
// Lock waits are bounded by `lock_timeout = 5s`; a timeout becomes
// 503 BUSY_RETRY. Every error (from `fn` or from COMMIT, e.g. a deferred
// constraint trigger) is passed through mapDbError; the transaction is rolled
// back, so a failed command leaves nothing behind.
//
// The Prisma client is a parameter (not imported) so this module and its
// unit tests work without a generated client.
import { ROLES } from '@roadtrack/shared';
import { mapDbError } from './errors.js';

/** PostgreSQL lock_timeout for every command (ARCHITECTURE §13). */
export const LOCK_TIMEOUT = '5s';

/** Advisory lock keys (contract: two-key form, `objsubid = 2` in pg_locks). */
export const CONFIG_LOCK = Object.freeze([0, 0]);
export const PACKAGE_LOCK_CLASS = 1;

/**
 * Interactive-transaction limits. `maxWait` bounds the wait for a pooled
 * connection. `timeout` must cover two lock waits of up to 5 s each (config,
 * then package) plus the command's own work.
 */
export const TRANSACTION_LIMITS = Object.freeze({ maxWait: 5_000, timeout: 30_000 });

const INT32_MAX = 2_147_483_647;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_VALUES = new Set(Object.values(ROLES));

function assertPrisma(prisma, helper) {
  // A transaction client has $transaction (Prisma 7 runs it inside the same
  // transaction) but no $connect. Nesting is refused: it could take a second
  // package lock, breaking the fixed lock order (ARCHITECTURE §13).
  if (
    prisma === null ||
    typeof prisma !== 'object' ||
    typeof prisma.$transaction !== 'function' ||
    typeof prisma.$connect !== 'function'
  ) {
    throw new TypeError(`${helper}: a root PrismaClient is required (helpers cannot be nested)`);
  }
}

function assertFn(fn, helper) {
  if (typeof fn !== 'function') throw new TypeError(`${helper}: fn must be a function`);
}

/**
 * Validates and normalises the command context shared by package and config
 * commands. Invalid input is a programming error, hence TypeError.
 */
function commandContext(helper, { actor, now, requestId } = {}) {
  if (actor === null || typeof actor !== 'object') {
    throw new TypeError(`${helper}: actor is required`);
  }
  if (typeof actor.id !== 'string' || !UUID.test(actor.id)) {
    throw new TypeError(`${helper}: actor.id must be a UUID`);
  }
  if (!ROLE_VALUES.has(actor.role)) {
    throw new TypeError(`${helper}: actor.role must be one of ${[...ROLE_VALUES].join(', ')}`);
  }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError(`${helper}: now must be a valid Date`);
  }
  if (requestId !== undefined && requestId !== null && typeof requestId !== 'string') {
    throw new TypeError(`${helper}: requestId must be a string when given`);
  }
  return {
    actorId: actor.id.toLowerCase(),
    commandAt: now.toISOString(),
    // Always set, so a trigger never sees a value from an earlier command;
    // an empty string means "no request id".
    requestId: requestId ?? '',
  };
}

function assertPackageId(helper, packageId) {
  if (!Number.isInteger(packageId) || packageId < 1 || packageId > INT32_MAX) {
    throw new TypeError(`${helper}: packageId must be a positive 32-bit integer`);
  }
}

/** Statements every command transaction starts with (before taking locks). */
async function prepareCommand(tx, { actorId, commandAt, requestId }) {
  // SET cannot take bind parameters; the value is a constant.
  await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
  // set_config(..., true) is transaction-local: it ends with the transaction.
  await tx.$executeRaw`SELECT set_config('roadtrack.actor_id', ${actorId}, true),
    set_config('roadtrack.command_at', ${commandAt}, true),
    set_config('roadtrack.request_id', ${requestId}, true)`;
}

async function inTransaction(prisma, options, body) {
  try {
    return await prisma.$transaction(body, { ...TRANSACTION_LIMITS, ...options });
  } catch (err) {
    throw mapDbError(err);
  }
}

/**
 * Runs `fn(tx)` as a command on one package: READ COMMITTED, lock_timeout 5 s,
 * config lock shared, package lock exclusive, command context set.
 * @template T
 * @param {object} prisma root PrismaClient
 * @param {{ packageId: number, actor: { id: string, role: string }, now: Date, requestId?: string }} context
 * @param {(tx: object) => Promise<T>} fn
 * @returns {Promise<T>} what `fn` returns, after COMMIT
 * @throws {AppError} database errors mapped by mapDbError (503 BUSY_RETRY on lock timeout)
 */
export async function runPackageCommand(prisma, context, fn) {
  const helper = 'runPackageCommand';
  assertPrisma(prisma, helper);
  assertFn(fn, helper);
  const settings = commandContext(helper, context);
  const { packageId } = context;
  assertPackageId(helper, packageId);

  return inTransaction(prisma, { isolationLevel: 'ReadCommitted' }, async (tx) => {
    await prepareCommand(tx, settings);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${CONFIG_LOCK[0]}::int, ${CONFIG_LOCK[1]}::int)`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${PACKAGE_LOCK_CLASS}::int, ${packageId}::int)`;
    return fn(tx);
  });
}

/**
 * Runs `fn(tx)` in one REPEATABLE READ, READ ONLY snapshot. Writes fail.
 * @template T
 * @param {object} prisma root PrismaClient
 * @param {(tx: object) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function runSnapshotRead(prisma, fn) {
  const helper = 'runSnapshotRead';
  assertPrisma(prisma, helper);
  assertFn(fn, helper);

  return inTransaction(prisma, { isolationLevel: 'RepeatableRead' }, async (tx) => {
    // Must precede every query: the snapshot is taken by the first query.
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    return fn(tx);
  });
}

/**
 * Runs `fn(tx)` as an admin configuration change: READ COMMITTED,
 * lock_timeout 5 s, config lock EXCLUSIVE, command context set.
 * @template T
 * @param {object} prisma root PrismaClient
 * @param {{ actor: { id: string, role: string }, now: Date, requestId?: string }} context
 * @param {(tx: object) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function runConfigCommand(prisma, context, fn) {
  const helper = 'runConfigCommand';
  assertPrisma(prisma, helper);
  assertFn(fn, helper);
  const settings = commandContext(helper, context);

  return inTransaction(prisma, { isolationLevel: 'ReadCommitted' }, async (tx) => {
    await prepareCommand(tx, settings);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CONFIG_LOCK[0]}::int, ${CONFIG_LOCK[1]}::int)`;
    return fn(tx);
  });
}
