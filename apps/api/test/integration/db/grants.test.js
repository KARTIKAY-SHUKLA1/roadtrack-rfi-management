// DB15: privileges of the application role roadtrack_app (migration 3).
// The test connection is the schema owner (a superuser); `SET LOCAL ROLE
// roadtrack_app` inside a transaction makes every statement run with the
// application role's privileges only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  buildStack,
  command,
  createPackage,
  flagAbove,
  resolveFlag,
  revoke,
  seedReference,
  transaction,
} from '../support/facts.js';

const APP = 'roadtrack_app';

/** Expected table privileges (contract DB15); everything else must be absent. */
const EXPECTED = {
  audit_log: ['SELECT', 'INSERT'],
  approval_segment: ['SELECT', 'INSERT'],
  revocation: ['SELECT', 'INSERT'],
  rfi_status_history: ['SELECT', 'INSERT'],
  plan_entry: ['SELECT', 'INSERT'],
  rfi: ['SELECT', 'INSERT', 'UPDATE'],
  risk_flag: ['SELECT', 'INSERT', 'UPDATE'],
  rfi_counter: ['SELECT', 'INSERT', 'UPDATE'],
  plan: ['SELECT', 'INSERT', 'UPDATE'],
  app_user: ['SELECT', 'INSERT', 'UPDATE'],
  company: ['SELECT', 'INSERT', 'UPDATE'],
  project: ['SELECT', 'INSERT', 'UPDATE'],
  package: ['SELECT', 'INSERT', 'UPDATE'],
  layer: ['SELECT', 'INSERT', 'UPDATE'],
  package_engineer: ['SELECT', 'INSERT', 'DELETE'],
  _prisma_migrations: ['SELECT'],
};
const ALL = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];

describe.skipIf(!TEST_URL)('application role privileges (DB15)', () => {
  let db;
  let ref;
  beforeAll(async () => {
    db = await createTestDatabase();
    ref = await seedReference(db.pool);
  });
  afterAll(async () => db?.drop());

  /** Runs fn as roadtrack_app in a transaction that is always rolled back. */
  const asApp = (fn) =>
    transaction(
      db.pool,
      async (q) => {
        await q.query(`SET LOCAL ROLE ${APP}`);
        return fn(q);
      },
      { commit: false },
    );

  it('has exactly the granted privileges on every table, and none for PUBLIC', async () => {
    const { rows: tables } = await db.pool.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    );
    expect(tables.map((t) => t.tablename).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const { tablename } of tables) {
      const { rows } = await db.pool.query(
        `SELECT p AS privilege,
                has_table_privilege($1, $2, p) AS app,
                has_table_privilege('public', $2, p) AS public
         FROM unnest($3::text[]) AS p`,
        [APP, `public.${tablename}`, ALL],
      );
      const granted = rows.filter((r) => r.app).map((r) => r.privilege);
      expect({ table: tablename, granted }).toEqual({
        table: tablename,
        granted: EXPECTED[tablename],
      });
      expect(rows.filter((r) => r.public)).toEqual([]);
    }
    const { rows: sequences } = await db.pool.query(
      `SELECT c.relname, has_sequence_privilege($1, c.oid, 'USAGE') AS usage
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind = 'S' AND n.nspname = 'public'`,
      [APP],
    );
    expect(sequences.length).toBeGreaterThan(0);
    expect(sequences.every((s) => s.usage)).toBe(true);
  });

  it('can INSERT and SELECT the append-only tables', async () => {
    const rows = await asApp(async (q) => {
      await q.query(
        `INSERT INTO audit_log (entity_type, entity_id, action, actor_id, actor_role)
         VALUES ('rfi', 'x', 'create', $1, 'CONTRACTOR')`,
        [ref.users.contractor.id],
      );
      return (await q.query('SELECT count(*)::int AS n FROM audit_log')).rows;
    });
    expect(rows[0].n).toBe(1);
  });

  it.each([
    ['UPDATE audit_log SET reason = NULL'],
    ['DELETE FROM audit_log'],
    ['UPDATE approval_segment SET end_m = end_m'],
    ['DELETE FROM approval_segment'],
    ['UPDATE revocation SET reason = reason'],
    ['DELETE FROM revocation'],
    ['UPDATE rfi_status_history SET request_id = NULL'],
    ['DELETE FROM rfi_status_history'],
    ['UPDATE plan_entry SET planned_m = 0'],
    ['DELETE FROM plan_entry'],
    ['DELETE FROM rfi'],
    ['DELETE FROM risk_flag'],
    ['DELETE FROM plan'],
    ['DELETE FROM layer'],
    ['DELETE FROM app_user'],
    ['TRUNCATE rfi CASCADE'],
    ['TRUNCATE audit_log'],
    ['TRUNCATE package_engineer'],
    ['CREATE TABLE intruder (id int)'],
    ['DROP TRIGGER rt_10_append_only ON audit_log'],
  ])('refuses %s (42501)', async (sql) => {
    await expect(asApp((q) => q.query(sql))).rejects.toMatchObject({ code: '42501' });
  });

  it('can unassign an engineer (DELETE on package_engineer)', async () => {
    const pkg = await createPackage(db.pool, ref);
    const { rowCount } = await asApp((q) =>
      q.query('DELETE FROM package_engineer WHERE package_id = $1 AND user_id = $2', [
        pkg,
        ref.users.engineer2.id,
      ]),
    );
    expect(rowCount).toBe(1);
  });

  it('runs a whole Variant B command as the application role (triggers need no extra rights)', async () => {
    const pkg = await createPackage(db.pool, ref);
    const run = (fn) =>
      command(db.pool, { packageId: pkg, actorId: ref.users.engineer.id, role: APP }, fn);
    const { s, flag } = await run(async (q) => {
      const stack = await buildStack(q, ref, {
        packageId: pkg,
        layers: ['EMBANKMENT', 'SUBGRADE'],
        startM: 0,
        endM: 1000,
      });
      const v = await revoke(q, stack.EMBANKMENT.segment, { startM: 100, endM: 300 });
      return { s: stack, flag: (await flagAbove(q, v))[0] };
    });
    await run(async (q) => {
      const v = await revoke(q, s.SUBGRADE.segment, {
        startM: 100,
        endM: 300,
        source: 'FLAG_RESOLUTION',
        sourceFlagId: flag.id,
      });
      await resolveFlag(q, flag, { resolution: 'REVOKED', revocationId: v.id });
    });
    const { rows } = await db.pool.query(
      `SELECT count(*)::int AS n FROM rfi_status_history WHERE package_id = $1`,
      [pkg],
    );
    expect(rows[0].n).toBeGreaterThan(0);
    // the integrity triggers still apply to the application role
    await expect(
      run((q) => revoke(q, s.SUBGRADE.segment, { startM: 150, endM: 200 })),
    ).rejects.toMatchObject({ code: '23P01', constraint: 'revocation_no_double' });
    await expect(
      command(
        db.pool,
        { packageId: pkg, actorId: ref.users.engineer.id, role: APP, lock: false },
        (q) => revoke(q, s.EMBANKMENT.segment, { startM: 500, endM: 600 }),
      ),
    ).rejects.toMatchObject({ code: 'RT001' });
  });
});
