// Concurrency behaviour of the transaction helpers against a real PostgreSQL
// (ARCHITECTURE §13). Synchronisation uses explicit barriers (promises) and
// bounded polling of pg_locks for a waiting advisory lock; never fixed sleeps.
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../../src/lib/errors.js';
import { createPrisma } from '../../../src/db/client.js';
import {
  runConfigCommand,
  runPackageCommand,
  runSnapshotRead,
} from '../../../src/db/transactions.js';
import { TEST_URL, createTestDatabase } from '../support/db.js';

/** A promise with its resolve function exposed (a one-shot barrier). */
function barrier() {
  let open;
  const reached = new Promise((resolve) => {
    open = resolve;
  });
  return { open, reached };
}

/** A strictly increasing command clock, one minute per tick. */
let clockMs = Date.parse('2026-12-01T08:00:00.000Z');
const tick = () => new Date((clockMs += 60_000));

/** Reference data: one contractor, one engineer, three packages, one layer. */
async function seedReference(pool) {
  const one = async (sql, params) => (await pool.query(sql, params)).rows[0];
  const company = await one(
    `INSERT INTO company (name, kind) VALUES ('Contractor Co', 'CONTRACTOR') RETURNING id`,
  );
  const project = await one(
    `INSERT INTO project (code, name) VALUES ('NH-1', 'Highway') RETURNING id`,
  );
  const packages = [];
  for (const code of ['PKG-1', 'PKG-2', 'PKG-3']) {
    const row = await one(
      `INSERT INTO package (project_id, code, name, contractor_company_id)
       VALUES ($1, $2, $2, $3) RETURNING id`,
      [project.id, code, company.id],
    );
    packages.push(row.id);
  }
  const layer = await one(
    `INSERT INTO layer (code, name, sequence) VALUES ('GSB', 'GSB', 1) RETURNING id`,
  );
  const contractor = await one(
    `INSERT INTO app_user (email, password_hash, name, role, company_id)
     VALUES ('contractor@example.test', 'x', 'Contractor', 'CONTRACTOR', $1) RETURNING id`,
    [company.id],
  );
  const engineer = await one(
    `INSERT INTO app_user (email, password_hash, name, role)
     VALUES ('engineer@example.test', 'x', 'Engineer', 'ENGINEER') RETURNING id`,
  );
  const admin = await one(
    `INSERT INTO app_user (email, password_hash, name, role)
     VALUES ('admin@example.test', 'x', 'Admin', 'ADMIN') RETURNING id`,
  );
  for (const packageId of packages) {
    await pool.query(`INSERT INTO package_engineer (package_id, user_id) VALUES ($1, $2)`, [
      packageId,
      engineer.id,
    ]);
  }
  return {
    packages,
    layerId: layer.id,
    contractor: { id: contractor.id, role: 'CONTRACTOR' },
    engineer: { id: engineer.id, role: 'ENGINEER' },
    admin: { id: admin.id, role: 'ADMIN' },
  };
}

describe.skipIf(!TEST_URL)('concurrency', () => {
  let db;
  let prisma;
  let ref;
  let serial = 0;

  beforeAll(async () => {
    db = await createTestDatabase();
    prisma = createPrisma({ connectionString: db.url, max: 8 });
    ref = await seedReference(db.pool);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await db?.drop();
  });

  const as = (actor, packageId) => ({ packageId, actor, now: tick() });

  /** Inserts a DRAFT RFI (status DRAFT, version 0) inside a command. */
  async function insertDraft(tx, packageId, startM, endM) {
    const id = randomUUID();
    serial += 1;
    await tx.$executeRaw`
      INSERT INTO rfi (id, package_id, layer_id, serial, revision, root_rfi_id, origin,
                       start_m, end_m, status, version, created_by)
      VALUES (${id}::uuid, ${packageId}::int, ${ref.layerId}::int, ${serial}::int, 0, ${id}::uuid,
              'NEW', ${startM}::int, ${endM}::int, 'DRAFT', 0, ${ref.contractor.id}::uuid)`;
    return id;
  }

  const at = () => new Date(clockMs).toISOString();

  const submit = (tx, id) => tx.$executeRaw`
    UPDATE rfi SET status = 'SUBMITTED', submitted_at = ${at()}::timestamptz,
                   version = version + 1, updated_at = ${at()}::timestamptz
    WHERE id = ${id}::uuid`;

  const schedule = (tx, id) => tx.$executeRaw`
    UPDATE rfi SET status = 'SCHEDULED', scheduled_for = ${at()}::timestamptz,
                   scheduled_by = ${ref.engineer.id}::uuid, version = version + 1
    WHERE id = ${id}::uuid`;

  const inspect = (tx, id) => tx.$executeRaw`
    UPDATE rfi SET status = 'INSPECTED', inspected_at = ${at()}::timestamptz,
                   inspected_by = ${ref.engineer.id}::uuid, inspection_notes = 'compaction ok',
                   version = version + 1
    WHERE id = ${id}::uuid`;

  /** Full approval: status APPROVED plus its approval segment (= RFI range). */
  async function approve(tx, id) {
    await tx.$executeRaw`
      UPDATE rfi SET status = 'APPROVED', decided_at = ${at()}::timestamptz,
                     decided_by = ${ref.engineer.id}::uuid, version = version + 1
      WHERE id = ${id}::uuid`;
    await tx.$executeRaw`
      INSERT INTO approval_segment (rfi_id, package_id, layer_id, start_m, end_m,
                                    approved_by, approved_at)
      SELECT id, package_id, layer_id, start_m, end_m, ${ref.engineer.id}::uuid,
             ${at()}::timestamptz
      FROM rfi WHERE id = ${id}::uuid`;
  }

  /**
   * Waiting (not granted) advisory locks on key (k1, k2) in this test's
   * database (pg_locks is cluster-wide; other files run in parallel).
   */
  async function waiters(k1, k2, mode) {
    const { rows } = await db.pool.query(
      `SELECT count(*)::int AS n FROM pg_locks
       WHERE locktype = 'advisory' AND classid = $1::int::oid AND objid = $2::int::oid
         AND objsubid = 2 AND mode = $3 AND NOT granted
         AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      [k1, k2, mode],
    );
    return rows[0].n;
  }

  /** Polls pg_locks until a session waits for the lock (bounded: ~10 s). */
  async function untilWaiting(k1, k2, mode) {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      if ((await waiters(k1, k2, mode)) > 0) return;
      await delay(25);
    }
    throw new Error(`no session ever waited for advisory lock (${k1}, ${k2}) ${mode}`);
  }

  const rfiCount = async (packageId) =>
    (await db.pool.query(`SELECT count(*)::int AS n FROM rfi WHERE package_id = $1`, [packageId]))
      .rows[0].n;

  it('serialises two commands on the same package; the second sees the first one’s write', async () => {
    const packageId = ref.packages[0];
    const aLocked = barrier();
    const aRelease = barrier();
    let bStarted = false;
    let aRfi;

    const a = runPackageCommand(prisma, as(ref.contractor, packageId), async (tx) => {
      aLocked.open();
      await aRelease.reached;
      aRfi = await insertDraft(tx, packageId, 0, 100);
    });
    await aLocked.reached;

    const b = runPackageCommand(prisma, as(ref.contractor, packageId), async (tx) => {
      bStarted = true;
      const rows = await tx.$queryRaw`
        SELECT id::text FROM rfi WHERE package_id = ${packageId}::int ORDER BY created_at`;
      return rows.map((r) => r.id);
    });

    await untilWaiting(1, packageId, 'ExclusiveLock');
    expect(bStarted).toBe(false);

    aRelease.open();
    await a;
    expect(await b).toEqual([aRfi]);
    expect(bStarted).toBe(true);
  });

  it('does not block commands on different packages', async () => {
    const aLocked = barrier();
    const aRelease = barrier();
    const a = runPackageCommand(prisma, as(ref.contractor, ref.packages[0]), async () => {
      aLocked.open();
      await aRelease.reached;
      return 'a';
    });
    await aLocked.reached;
    try {
      // Completes while A still holds its package lock (and the shared config lock).
      const b = await runPackageCommand(prisma, as(ref.contractor, ref.packages[1]), async (tx) => {
        const [row] = await tx.$queryRaw`
          SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype = 'advisory' AND classid = 0 AND objid = 0 AND granted
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
        return row.n;
      });
      expect(b).toBe(2); // both commands hold the config lock in shared mode
    } finally {
      aRelease.open();
    }
    expect(await a).toBe('a');
  });

  it('gives up after lock_timeout (5 s) with 503 BUSY_RETRY and writes nothing', async () => {
    const packageId = ref.packages[2];
    const aLocked = barrier();
    const aRelease = barrier();
    const a = runPackageCommand(prisma, as(ref.contractor, packageId), async () => {
      aLocked.open();
      await aRelease.reached;
    });
    await aLocked.reached;
    const before = await rfiCount(packageId);

    let bRan = false;
    const started = performance.now();
    const error = await runPackageCommand(prisma, as(ref.contractor, packageId), async (tx) => {
      bRan = true;
      await insertDraft(tx, packageId, 0, 10);
    }).catch((err) => err);
    const waited = performance.now() - started;
    aRelease.open();
    await a;

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 503, code: 'BUSY_RETRY', sqlstate: '55P03' });
    expect(error.message).toMatch(/busy.*retry/i);
    expect(waited).toBeGreaterThanOrEqual(4_900);
    expect(bRan).toBe(false);
    expect(await rfiCount(packageId)).toBe(before);
  }, 20_000);

  describe('overlapping writes cannot bypass the constraints', () => {
    it('scripted: the waiting submission hits DB1 after the first commits (409 OVERLAP)', async () => {
      const packageId = ref.packages[1];
      const [x, y] = await runPackageCommand(prisma, as(ref.contractor, packageId), async (tx) => [
        await insertDraft(tx, packageId, 1000, 1200),
        await insertDraft(tx, packageId, 1100, 1300), // drafts reserve nothing
      ]);

      const aLocked = barrier();
      const aRelease = barrier();
      const a = runPackageCommand(prisma, as(ref.contractor, packageId), async (tx) => {
        await submit(tx, x);
        aLocked.open();
        await aRelease.reached;
      });
      await aLocked.reached;
      const b = runPackageCommand(prisma, as(ref.contractor, packageId), (tx) => submit(tx, y));
      await untilWaiting(1, packageId, 'ExclusiveLock');
      aRelease.open();
      await a;

      const error = await b.catch((err) => err);
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({
        status: 409,
        code: 'OVERLAP',
        sqlstate: '23P01',
        constraint: 'rfi_open_no_overlap',
      });
      const { rows } = await db.pool.query(
        `SELECT id::text, status::text, version FROM rfi WHERE id IN ($1, $2) ORDER BY start_m`,
        [x, y],
      );
      expect(rows).toEqual([
        { id: x, status: 'SUBMITTED', version: 1 },
        { id: y, status: 'DRAFT', version: 0 },
      ]);
    });

    it('unscripted race: exactly one of two simultaneous submissions succeeds', async () => {
      const packageId = ref.packages[2];
      const [x, y] = await runPackageCommand(prisma, as(ref.contractor, packageId), async (tx) => [
        await insertDraft(tx, packageId, 3000, 3500),
        await insertDraft(tx, packageId, 3400, 3600),
      ]);
      const results = await Promise.allSettled([
        runPackageCommand(prisma, as(ref.contractor, packageId), (tx) => submit(tx, x)),
        runPackageCommand(prisma, as(ref.contractor, packageId), (tx) => submit(tx, y)),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const [rejected] = results.filter((r) => r.status === 'rejected');
      expect(rejected.reason).toMatchObject({ status: 409, code: 'OVERLAP' });
      const { rows } = await db.pool.query(
        `SELECT count(*)::int AS n FROM rfi WHERE id IN ($1, $2) AND status = 'SUBMITTED'`,
        [x, y],
      );
      expect(rows[0].n).toBe(1);
    });

    it('scripted: a submission waiting behind an approval hits DB6 (409 OVERLAP)', async () => {
      const packageId = ref.packages[0];
      const [x, y] = await runPackageCommand(prisma, as(ref.engineer, packageId), async (tx) => {
        const first = await insertDraft(tx, packageId, 8000, 8500);
        await submit(tx, first);
        await schedule(tx, first);
        await inspect(tx, first);
        const second = await insertDraft(tx, packageId, 8400, 8800);
        return [first, second];
      });

      const aLocked = barrier();
      const aRelease = barrier();
      const a = runPackageCommand(prisma, as(ref.engineer, packageId), async (tx) => {
        await approve(tx, x);
        aLocked.open();
        await aRelease.reached;
      });
      await aLocked.reached;
      const b = runPackageCommand(prisma, as(ref.contractor, packageId), (tx) => submit(tx, y));
      await untilWaiting(1, packageId, 'ExclusiveLock');
      aRelease.open();
      await a;

      const error = await b.catch((err) => err);
      expect(error).toBeInstanceOf(AppError);
      // X is no longer open, so DB1 cannot fire: DB6 must see A's approval.
      expect(error).toMatchObject({ status: 409, code: 'OVERLAP', sqlstate: 'RT003' });
      const { rows } = await db.pool.query(`SELECT status::text FROM rfi WHERE id = $1`, [y]);
      expect(rows[0].status).toBe('DRAFT');
    });
  });

  describe('runConfigCommand', () => {
    it('blocks package commands while it runs (config lock exclusive vs shared)', async () => {
      const packageId = ref.packages[1];
      const cfgLocked = barrier();
      const cfgRelease = barrier();
      const order = [];
      const cfg = runConfigCommand(prisma, { actor: ref.admin, now: tick() }, async () => {
        cfgLocked.open();
        await cfgRelease.reached;
        order.push('config');
      });
      await cfgLocked.reached;

      const cmd = runPackageCommand(prisma, as(ref.contractor, packageId), async () => {
        order.push('package');
      });
      await untilWaiting(0, 0, 'ShareLock');
      expect(order).toEqual([]);
      cfgRelease.open();
      await Promise.all([cfg, cmd]);
      expect(order).toEqual(['config', 'package']);
    });

    it('waits for running package commands to finish', async () => {
      const packageId = ref.packages[2];
      const cmdLocked = barrier();
      const cmdRelease = barrier();
      const order = [];
      const cmd = runPackageCommand(prisma, as(ref.contractor, packageId), async () => {
        cmdLocked.open();
        await cmdRelease.reached;
        order.push('package');
      });
      await cmdLocked.reached;

      const cfg = runConfigCommand(prisma, { actor: ref.admin, now: tick() }, async () => {
        order.push('config');
      });
      await untilWaiting(0, 0, 'ExclusiveLock');
      expect(order).toEqual([]);
      cmdRelease.open();
      await Promise.all([cmd, cfg]);
      expect(order).toEqual(['package', 'config']);
    });
  });

  describe('runSnapshotRead', () => {
    it('sees one snapshot for all its queries, even after another commit', async () => {
      const packageId = ref.packages[1];
      const firstRead = barrier();
      const otherCommitted = barrier();

      const snapshot = runSnapshotRead(prisma, async (tx) => {
        const [before] = await tx.$queryRaw`
          SELECT count(*)::int AS n FROM rfi WHERE package_id = ${packageId}::int`;
        firstRead.open();
        await otherCommitted.reached;
        const [after] = await tx.$queryRaw`
          SELECT count(*)::int AS n FROM rfi WHERE package_id = ${packageId}::int`;
        return [before.n, after.n];
      });

      await firstRead.reached;
      // A package command commits while the snapshot is open: snapshots take
      // no locks, so neither side waits for the other.
      await runPackageCommand(prisma, as(ref.contractor, packageId), (tx) =>
        insertDraft(tx, packageId, 15000, 15100),
      );
      const committed = await rfiCount(packageId);
      otherCommitted.open();

      const [before, after] = await snapshot;
      expect(after).toBe(before);
      expect(committed).toBe(before + 1);
      const [fresh] = await runSnapshotRead(
        prisma,
        (tx) =>
          tx.$queryRaw`SELECT count(*)::int AS n FROM rfi WHERE package_id = ${packageId}::int`,
      );
      expect(fresh.n).toBe(before + 1);
    });
  });
});
