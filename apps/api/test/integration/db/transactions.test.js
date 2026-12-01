// Transaction helpers against a real PostgreSQL (ARCHITECTURE §13):
// isolation levels, command context, locks, rollback (including failures at
// COMMIT), error mapping, the audit writer and the DB7 lock assertion.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../../src/lib/errors.js';
import { createPrisma } from '../../../src/db/client.js';
import { writeAudit } from '../../../src/db/audit.js';
import { mapDbError } from '../../../src/db/errors.js';
import {
  runConfigCommand,
  runPackageCommand,
  runSnapshotRead,
} from '../../../src/db/transactions.js';
import { TEST_URL, createTestDatabase } from '../support/db.js';

// The DB7 lock assertion and DB18 approval-state check arrive with the
// integrity migration; their tests run once it exists.
const hasIntegrity = existsSync(
  new URL('../../../prisma/migrations/20261201000100_integrity/migration.sql', import.meta.url),
);

const NOW = new Date('2026-12-01T09:30:00.000Z');

/** Reference data: one contractor, one engineer, two packages, two layers. */
async function seedReference(pool) {
  const one = async (sql, params) => (await pool.query(sql, params)).rows[0];
  const company = await one(
    `INSERT INTO company (name, kind) VALUES ('Contractor Co', 'CONTRACTOR') RETURNING id`,
  );
  const project = await one(
    `INSERT INTO project (code, name) VALUES ('NH-1', 'Highway') RETURNING id`,
  );
  const packages = [];
  for (const code of ['PKG-1', 'PKG-2']) {
    const row = await one(
      `INSERT INTO package (project_id, code, name, contractor_company_id)
       VALUES ($1, $2, $2, $3) RETURNING id`,
      [project.id, code, company.id],
    );
    packages.push(row.id);
  }
  const gsb = await one(
    `INSERT INTO layer (code, name, sequence) VALUES ('GSB', 'GSB', 1) RETURNING id`,
  );
  await pool.query(`INSERT INTO layer (code, name, sequence) VALUES ('WMM', 'WMM', 2)`);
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
    layerId: gsb.id,
    contractor: { id: contractor.id, role: 'CONTRACTOR' },
    engineer: { id: engineer.id, role: 'ENGINEER' },
    admin: { id: admin.id, role: 'ADMIN' },
  };
}

/** Inserts a DRAFT RFI the way commands will (status DRAFT, version 0). */
async function insertDraft(tx, { packageId, layerId, serial, startM, endM, createdBy }) {
  const id = randomUUID();
  await tx.$executeRaw`
    INSERT INTO rfi (id, package_id, layer_id, serial, revision, root_rfi_id, origin,
                     start_m, end_m, status, version, created_by, created_at, updated_at)
    VALUES (${id}::uuid, ${packageId}::int, ${layerId}::int, ${serial}::int, 0, ${id}::uuid, 'NEW',
            ${startM}::int, ${endM}::int, 'DRAFT', 0, ${createdBy}::uuid,
            ${NOW.toISOString()}::timestamptz, ${NOW.toISOString()}::timestamptz)`;
  return id;
}

describe.skipIf(!TEST_URL)('transaction helpers', () => {
  let db;
  let prisma;
  let ref;
  let serial = 0;
  const nextSerial = () => (serial += 1);

  const count = async (sql, params) => (await db.pool.query(sql, params)).rows[0].n;

  beforeAll(async () => {
    db = await createTestDatabase();
    prisma = createPrisma({ connectionString: db.url, max: 6 });
    ref = await seedReference(db.pool);
    // A test-only deferred constraint trigger: fails at COMMIT whenever a
    // probe row exists, like the DB18/DB19 deferred checks do.
    await db.pool.query(`
      CREATE TABLE zz_commit_probe (id int);
      CREATE FUNCTION zz_commit_probe_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'probe refused at commit' USING ERRCODE = 'RT009'; END $$;
      CREATE CONSTRAINT TRIGGER zz_commit_probe_check AFTER INSERT ON zz_commit_probe
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION zz_commit_probe_fail();
    `);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await db?.drop();
  });

  const command = (extra = {}) => ({
    packageId: ref.packages[0],
    actor: ref.contractor,
    now: NOW,
    ...extra,
  });

  describe('runPackageCommand', () => {
    it('runs READ COMMITTED with lock_timeout 5s and the command context', async () => {
      const settings = await runPackageCommand(
        prisma,
        command({ requestId: 'req-42' }),
        (tx) =>
          tx.$queryRaw`
          SELECT current_setting('transaction_isolation') AS isolation,
                 current_setting('transaction_read_only') AS read_only,
                 current_setting('lock_timeout') AS lock_timeout,
                 current_setting('roadtrack.actor_id') AS actor_id,
                 current_setting('roadtrack.command_at') AS command_at,
                 current_setting('roadtrack.request_id') AS request_id`,
      );
      expect(settings).toEqual([
        {
          isolation: 'read committed',
          read_only: 'off',
          lock_timeout: '5s',
          actor_id: ref.contractor.id,
          command_at: NOW.toISOString(),
          request_id: 'req-42',
        },
      ]);
    });

    it('sets an empty request id when none is given', async () => {
      const [row] = await runPackageCommand(
        prisma,
        command(),
        (tx) => tx.$queryRaw`SELECT current_setting('roadtrack.request_id') AS request_id`,
      );
      expect(row.request_id).toBe('');
    });

    it('holds the config lock shared and the package lock exclusive inside fn', async () => {
      const packageId = ref.packages[1];
      const locks = await runPackageCommand(
        prisma,
        command({ packageId }),
        (tx) => tx.$queryRaw`
          SELECT classid::int AS k1, objid::int AS k2, mode, granted
          FROM pg_locks
          WHERE pid = pg_backend_pid() AND locktype = 'advisory' AND objsubid = 2
          ORDER BY classid`,
      );
      expect(locks).toEqual([
        { k1: 0, k2: 0, mode: 'ShareLock', granted: true },
        { k1: 1, k2: packageId, mode: 'ExclusiveLock', granted: true },
      ]);
      // Transaction-level locks end with the transaction. (pg_locks is
      // cluster-wide: other test files run in parallel in other databases.)
      expect(
        await count(
          `SELECT count(*)::int AS n FROM pg_locks
           WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
        ),
      ).toBe(0);
    });

    it('does not leak the command context to the next transaction on the connection', async () => {
      const single = createPrisma({ connectionString: db.url, max: 1 });
      try {
        await runPackageCommand(single, command({ requestId: 'r' }), async () => {});
        const [row] = await runSnapshotRead(
          single,
          (tx) => tx.$queryRaw`
            SELECT coalesce(current_setting('roadtrack.actor_id', true), '') AS actor_id,
                   current_setting('lock_timeout') AS lock_timeout`,
        );
        expect(row.actor_id).toBe('');
        expect(row.lock_timeout).not.toBe('5s');
      } finally {
        await single.$disconnect();
      }
    });

    it('commits the writes of fn and returns its result', async () => {
      const id = await runPackageCommand(prisma, command(), async (tx) => {
        const rfiId = await insertDraft(tx, {
          packageId: ref.packages[0],
          layerId: ref.layerId,
          serial: nextSerial(),
          startM: 0,
          endM: 100,
          createdBy: ref.contractor.id,
        });
        await writeAudit(tx, {
          entityType: 'rfi',
          entityId: rfiId,
          action: 'create',
          actor: ref.contractor,
          newValue: { status: 'DRAFT', range: [0, 100] },
          requestId: 'req-audit',
          at: NOW,
        });
        return rfiId;
      });
      expect(await count(`SELECT count(*)::int AS n FROM rfi WHERE id = $1`, [id])).toBe(1);
      const { rows } = await db.pool.query(
        `SELECT actor_id, actor_role, new_value, old_value, request_id, created_at
         FROM audit_log WHERE entity_id = $1`,
        [id],
      );
      expect(rows).toEqual([
        {
          actor_id: ref.contractor.id,
          actor_role: 'CONTRACTOR',
          new_value: { status: 'DRAFT', range: [0, 100] },
          old_value: null,
          request_id: 'req-audit',
          created_at: NOW,
        },
      ]);
    });

    it('rolls back everything when fn throws, and rethrows the error unchanged', async () => {
      const failure = new Error('domain check failed');
      let rfiId;
      await expect(
        runPackageCommand(prisma, command(), async (tx) => {
          rfiId = await insertDraft(tx, {
            packageId: ref.packages[0],
            layerId: ref.layerId,
            serial: nextSerial(),
            startM: 100,
            endM: 200,
            createdBy: ref.contractor.id,
          });
          await writeAudit(tx, { entityType: 'rfi', entityId: rfiId, action: 'create', at: NOW });
          throw failure;
        }),
      ).rejects.toBe(failure);
      expect(await count(`SELECT count(*)::int AS n FROM rfi WHERE id = $1`, [rfiId])).toBe(0);
      expect(
        await count(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1`, [rfiId]),
      ).toBe(0);
    });

    it('rethrows an AppError from fn unchanged', async () => {
      const stale = new AppError(409, 'STALE_RFI', 'Already approved');
      await expect(
        runPackageCommand(prisma, command(), async () => {
          throw stale;
        }),
      ).rejects.toBe(stale);
    });

    it('rolls back everything when COMMIT fails (deferred constraint) and maps the error', async () => {
      let rfiId;
      const error = await runPackageCommand(prisma, command(), async (tx) => {
        rfiId = await insertDraft(tx, {
          packageId: ref.packages[0],
          layerId: ref.layerId,
          serial: nextSerial(),
          startM: 200,
          endM: 300,
          createdBy: ref.contractor.id,
        });
        await writeAudit(tx, { entityType: 'rfi', entityId: rfiId, action: 'create', at: NOW });
        await tx.$executeRaw`INSERT INTO zz_commit_probe VALUES (1)`;
      }).catch((err) => err);
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ status: 500, code: 'INTERNAL', sqlstate: 'RT009' });
      expect(error.message).toBe('An unexpected error occurred.');
      // Observed shape: COMMIT failures arrive as a bare DriverAdapterError.
      expect(error.cause.name).toBe('DriverAdapterError');
      expect(await count(`SELECT count(*)::int AS n FROM rfi WHERE id = $1`, [rfiId])).toBe(0);
      expect(
        await count(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1`, [rfiId]),
      ).toBe(0);
      expect(await count(`SELECT count(*)::int AS n FROM zz_commit_probe`)).toBe(0);
    });

    it('maps a constraint violation raised inside fn and keeps nothing', async () => {
      let rfiId;
      const error = await runPackageCommand(prisma, command(), async (tx) => {
        rfiId = await insertDraft(tx, {
          packageId: ref.packages[0],
          layerId: ref.layerId,
          serial: nextSerial(),
          startM: 300,
          endM: 400,
          createdBy: ref.contractor.id,
        });
        // DB8: an empty range violates rfi_range_ck (a programming error: 500).
        await insertDraft(tx, {
          packageId: ref.packages[0],
          layerId: ref.layerId,
          serial: nextSerial(),
          startM: 400,
          endM: 400,
          createdBy: ref.contractor.id,
        });
      }).catch((err) => err);
      expect(error).toMatchObject({
        status: 500,
        code: 'INTERNAL',
        sqlstate: '23514',
        constraint: 'rfi_range_ck',
      });
      expect(error.cause.code).toBe('P2010');
      expect(await count(`SELECT count(*)::int AS n FROM rfi WHERE id = $1`, [rfiId])).toBe(0);
    });

    it('cannot be nested (a transaction client is refused)', async () => {
      await expect(
        runPackageCommand(prisma, command(), (tx) =>
          runPackageCommand(tx, command(), async () => 1),
        ),
      ).rejects.toThrow(/cannot be nested/);
    });
  });

  describe('runSnapshotRead', () => {
    it('runs REPEATABLE READ, READ ONLY', async () => {
      const [row] = await runSnapshotRead(
        prisma,
        (tx) => tx.$queryRaw`
          SELECT current_setting('transaction_isolation') AS isolation,
                 current_setting('transaction_read_only') AS read_only`,
      );
      expect(row).toEqual({ isolation: 'repeatable read', read_only: 'on' });
    });

    it('refuses writes (25006, mapped to 500 without database text)', async () => {
      const error = await runSnapshotRead(prisma, (tx) =>
        writeAudit(tx, { entityType: 'x', entityId: 'y', action: 'z', at: NOW }),
      ).catch((err) => err);
      expect(error).toMatchObject({ status: 500, code: 'INTERNAL', sqlstate: '25006' });
      expect(error.message).toBe('An unexpected error occurred.');
    });
  });

  describe('runConfigCommand', () => {
    it('holds the config lock exclusively with the command context set', async () => {
      const [row] = await runConfigCommand(
        prisma,
        { actor: ref.admin, now: NOW, requestId: 'cfg-1' },
        (tx) => tx.$queryRaw`
          SELECT current_setting('transaction_isolation') AS isolation,
                 current_setting('lock_timeout') AS lock_timeout,
                 current_setting('roadtrack.actor_id') AS actor_id,
                 current_setting('roadtrack.request_id') AS request_id,
                 (SELECT array_agg(mode) FROM pg_locks
                  WHERE pid = pg_backend_pid() AND locktype = 'advisory') AS modes,
                 EXISTS (SELECT 1 FROM pg_locks
                         WHERE pid = pg_backend_pid() AND locktype = 'advisory'
                           AND classid = 0 AND objid = 0 AND objsubid = 2
                           AND mode = 'ExclusiveLock' AND granted) AS config_exclusive`,
      );
      expect(row).toEqual({
        isolation: 'read committed',
        lock_timeout: '5s',
        actor_id: ref.admin.id,
        request_id: 'cfg-1',
        modes: ['ExclusiveLock'],
        config_exclusive: true,
      });
    });
  });

  describe('live error shapes', () => {
    it('surfaces raw-query errors as P2010 with the SQLSTATE in driverAdapterError', async () => {
      const error = await prisma.$executeRaw`SELECT 1 / 0`.catch((err) => err);
      expect(error.code).toBe('P2010');
      expect(error.meta.driverAdapterError.cause.originalCode).toBe('22012');
      expect(mapDbError(error)).toMatchObject({ status: 500, code: 'INTERNAL' });
    });

    it('surfaces model unique violations as P2002 with the index name', async () => {
      const error = await prisma.company
        .create({ data: { name: 'Contractor Co', kind: 'CONTRACTOR' } })
        .catch((err) => err);
      expect(error.code).toBe('P2002');
      expect(mapDbError(error)).toMatchObject({
        sqlstate: '23505',
        constraint: 'company_name_key',
      });
    });
  });

  describe.skipIf(!hasIntegrity)('with the integrity migration', () => {
    it('DB7: refuses RFI writes made outside runPackageCommand (RT001)', async () => {
      const id = randomUUID();
      const insert = `
        INSERT INTO rfi (id, package_id, layer_id, serial, root_rfi_id, start_m, end_m, created_by)
        VALUES ($1, $2, $3, $4, $1, 0, 10, $5)`;
      const params = [id, ref.packages[0], ref.layerId, nextSerial(), ref.contractor.id];
      await expect(db.pool.query(insert, params)).rejects.toMatchObject({ code: 'RT001' });

      const viaPrisma = await prisma.$executeRawUnsafe(insert, ...params).catch((err) => err);
      expect(mapDbError(viaPrisma)).toMatchObject({
        status: 500,
        code: 'INTERNAL',
        sqlstate: 'RT001',
      });
    });

    it('DB7: a command on one package cannot write another package', async () => {
      const error = await runPackageCommand(prisma, command(), (tx) =>
        insertDraft(tx, {
          packageId: ref.packages[1],
          layerId: ref.layerId,
          serial: nextSerial(),
          startM: 0,
          endM: 10,
          createdBy: ref.contractor.id,
        }),
      ).catch((err) => err);
      expect(error).toMatchObject({ status: 500, code: 'INTERNAL', sqlstate: 'RT001' });
    });

    it('DB18: an approval without its segment fails at COMMIT and leaves nothing', async () => {
      let rfiId;
      const error = await runPackageCommand(
        prisma,
        command({ actor: ref.engineer }),
        async (tx) => {
          rfiId = await insertDraft(tx, {
            packageId: ref.packages[0],
            layerId: ref.layerId,
            serial: nextSerial(),
            startM: 5000,
            endM: 5100,
            createdBy: ref.contractor.id,
          });
          const at = NOW.toISOString();
          await tx.$executeRaw`UPDATE rfi SET status = 'SUBMITTED', submitted_at = ${at}::timestamptz,
          version = version + 1 WHERE id = ${rfiId}::uuid`;
          await tx.$executeRaw`UPDATE rfi SET status = 'SCHEDULED', scheduled_for = ${at}::timestamptz,
          scheduled_by = ${ref.engineer.id}::uuid, version = version + 1 WHERE id = ${rfiId}::uuid`;
          await tx.$executeRaw`UPDATE rfi SET status = 'INSPECTED', inspected_at = ${at}::timestamptz,
          inspected_by = ${ref.engineer.id}::uuid, inspection_notes = 'ok',
          version = version + 1 WHERE id = ${rfiId}::uuid`;
          await tx.$executeRaw`UPDATE rfi SET status = 'APPROVED', decided_at = ${at}::timestamptz,
          decided_by = ${ref.engineer.id}::uuid, version = version + 1 WHERE id = ${rfiId}::uuid`;
        },
      ).catch((err) => err);
      expect(error).toBeInstanceOf(AppError);
      expect(error.status).toBe(500);
      expect(['RT009', 'RT007']).toContain(error.sqlstate);
      expect(await count(`SELECT count(*)::int AS n FROM rfi WHERE id = $1`, [rfiId])).toBe(0);
      expect(
        await count(`SELECT count(*)::int AS n FROM rfi_status_history WHERE rfi_id = $1`, [rfiId]),
      ).toBe(0);
    });

    it('DB17: RFI inserts inside a command record status history from the context', async () => {
      const rfiId = await runPackageCommand(prisma, command({ requestId: 'hist-1' }), (tx) =>
        insertDraft(tx, {
          packageId: ref.packages[0],
          layerId: ref.layerId,
          serial: nextSerial(),
          startM: 6000,
          endM: 6100,
          createdBy: ref.contractor.id,
        }),
      );
      const { rows } = await db.pool.query(
        `SELECT from_status, to_status, changed_at, changed_by, request_id
         FROM rfi_status_history WHERE rfi_id = $1`,
        [rfiId],
      );
      expect(rows).toEqual([
        {
          from_status: null,
          to_status: 'DRAFT',
          changed_at: NOW,
          changed_by: ref.contractor.id,
          request_id: 'hist-1',
        },
      ]);
    });
  });
});
