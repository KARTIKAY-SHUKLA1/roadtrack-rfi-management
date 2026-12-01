// DB9 immutability: append-only tables refuse UPDATE / DELETE / TRUNCATE
// (RT010); rfi and risk_flag are never deleted (RT010); RFI identity and a
// frozen range never change (RT012); plans may only be deactivated (RT010).
// Flag write-once is covered in constraints.flags.test.js.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  buildStack,
  command,
  createPackage,
  createRfi,
  editRange,
  flagAbove,
  revoke,
  seedReference,
  submit,
  transaction,
  updateRfi,
} from '../support/facts.js';

describe.skipIf(!TEST_URL)('immutability (DB9)', () => {
  let db;
  let ref;
  let facts; // one RFI of every kind of history row, committed once
  beforeAll(async () => {
    db = await createTestDatabase();
    ref = await seedReference(db.pool);
    const pkg = ref.packageId;
    facts = await command(
      db.pool,
      { packageId: pkg, actorId: ref.users.engineer.id },
      async (q) => {
        const s = await buildStack(q, ref, {
          packageId: pkg,
          layers: ['EMBANKMENT', 'SUBGRADE'],
          startM: 0,
          endM: 1000,
        });
        const v = await revoke(q, s.EMBANKMENT.segment, { startM: 100, endM: 200 });
        const [flag] = await flagAbove(q, v);
        await q.query(
          `INSERT INTO audit_log (entity_type, entity_id, action, actor_id, actor_role)
         VALUES ('rfi', $1, 'approve', $2, 'ENGINEER')`,
          [s.EMBANKMENT.rfi.id, ref.users.engineer.id],
        );
        const plan = (
          await q.query(
            `INSERT INTO plan (package_id, version, uploaded_by, uploaded_at)
           VALUES ($1, 1, $2, now()) RETURNING *`,
            [pkg, ref.users.pm.id],
          )
        ).rows[0];
        await q.query(
          `INSERT INTO plan_entry (plan_id, layer_id, month, planned_m) VALUES ($1, $2, '2026-01-01', 500)`,
          [plan.id, ref.layers.EMBANKMENT.id],
        );
        return {
          pkg,
          rfi: s.EMBANKMENT.rfi,
          segment: s.EMBANKMENT.segment,
          revocation: v,
          flag,
          plan,
        };
      },
    );
  });
  afterAll(async () => db?.drop());

  // Statements run as the schema owner (superuser) under the package lock,
  // so only the immutability triggers can refuse them.
  const locked = (fn) =>
    command(db.pool, { packageId: facts.pkg, actorId: ref.users.engineer.id }, fn);

  describe('append-only tables refuse UPDATE, DELETE and TRUNCATE (RT010)', () => {
    const tables = {
      audit_log: { set: `reason = 'edited'`, where: 'true' },
      approval_segment: { set: 'end_m = end_m', where: 'true' },
      revocation: { set: `reason = 'edited'`, where: 'true' },
      rfi_status_history: { set: 'changed_at = changed_at', where: 'true' },
      plan_entry: { set: 'planned_m = 1', where: 'true' },
    };

    it.each(Object.keys(tables))('%s', async (table) => {
      const { set, where } = tables[table];
      const update = await locked((q) =>
        q.query(`UPDATE ${table} SET ${set} WHERE ${where}`),
      ).catch((e) => e);
      expect(update).toMatchObject({ code: 'RT010' });
      expect(update.message).toBe(
        `DB9: UPDATE on ${table} refused: the table keeps history and is append-only`,
      );
      await expect(locked((q) => q.query(`DELETE FROM ${table}`))).rejects.toMatchObject({
        code: 'RT010',
      });
      // CASCADE so foreign keys do not refuse first; the trigger refuses it.
      await expect(locked((q) => q.query(`TRUNCATE ${table} CASCADE`))).rejects.toMatchObject({
        code: 'RT010',
      });
      const { rows } = await db.pool.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows[0].n).toBeGreaterThan(0);
    });

    it('accepts further inserts (append)', async () => {
      await locked((q) =>
        q.query(
          `INSERT INTO audit_log (entity_type, entity_id, action) VALUES ('system', 'seed', 'note')`,
        ),
      );
    });
  });

  describe('rfi and risk_flag are never deleted (RT010)', () => {
    it.each(['rfi', 'risk_flag'])('%s refuses DELETE and TRUNCATE', async (table) => {
      await expect(locked((q) => q.query(`DELETE FROM ${table}`))).rejects.toMatchObject({
        code: 'RT010',
      });
      await expect(locked((q) => q.query(`TRUNCATE ${table} CASCADE`))).rejects.toMatchObject({
        code: 'RT010',
      });
    });
  });

  describe('RFI identity and frozen range (RT012)', () => {
    it('refuses a change of package_id (the target package lock is held too)', async () => {
      const other = await createPackage(db.pool, ref);
      const err = await locked(async (q) => {
        await q.query('SELECT pg_advisory_xact_lock(1, $1::int)', [other]);
        await updateRfi(q, facts.rfi, { package_id: other });
      }).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT012' });
    });

    it.each([
      ['layer_id', () => ref.layers.SUBGRADE.id],
      ['serial', () => 4242],
      ['revision', () => 9],
      ['root_rfi_id', () => facts.flag.rfi_id],
      ['created_by', () => ref.users.contractor.id],
      ['created_at', () => new Date('2020-01-01T00:00:00Z')],
    ])('refuses a change of %s', async (column, value) => {
      const err = await locked((q) => updateRfi(q, facts.rfi, { [column]: value() })).catch(
        (e) => e,
      );
      expect(err).toMatchObject({ code: 'RT012' });
      expect(err.message).toMatch(/^DB9: identity of RFI .* is immutable/);
    });

    it('refuses a range change after DRAFT and accepts it in DRAFT', async () => {
      const err = await locked((q) => editRange(q, facts.rfi, { startM: 0, endM: 900 })).catch(
        (e) => e,
      );
      expect(err).toMatchObject({ code: 'RT012' });
      expect(err.message).toMatch(/is frozen after DRAFT \(status PARTLY_APPROVED\)/);

      const pkg = await createPackage(db.pool, ref);
      const rfi = await command(
        db.pool,
        { packageId: pkg, actorId: ref.users.contractor.id },
        (q) =>
          createRfi(q, { packageId: pkg, layerId: ref.layers.EMBANKMENT.id, startM: 0, endM: 500 }),
      );
      const run = (fn) =>
        command(db.pool, { packageId: pkg, actorId: ref.users.contractor.id }, fn);
      expect((await run((q) => editRange(q, rfi, { startM: 50, endM: 450 }))).chainage).toBe(
        '[50,450)',
      );
      await run((q) => submit(q, rfi));
      await expect(run((q) => editRange(q, rfi, { startM: 0, endM: 450 }))).rejects.toMatchObject({
        code: 'RT012',
      });
    });

    it('accepts changes of the mutable columns (description, timestamps)', async () => {
      const row = await locked((q) =>
        updateRfi(q, facts.rfi, { description: 'corrected text', updated_at: new Date() }),
      );
      expect(row.description).toBe('corrected text');
    });
  });

  describe('plans may only be deactivated (RT010)', () => {
    it('refuses other plan changes and deletion', async () => {
      for (const set of [`version = 7`, `uploaded_at = now() - interval '1 day'`]) {
        await expect(
          transaction(db.pool, (q) =>
            q.query(`UPDATE plan SET ${set} WHERE id = $1`, [facts.plan.id]),
          ),
        ).rejects.toMatchObject({ code: 'RT010' });
      }
      await expect(
        transaction(db.pool, (q) => q.query('DELETE FROM plan WHERE id = $1', [facts.plan.id])),
      ).rejects.toMatchObject({ code: 'RT010' });
    });

    it('accepts deactivation but never reactivation', async () => {
      const plan2 = await transaction(db.pool, async (q) => {
        await q.query('UPDATE plan SET is_active = false WHERE id = $1', [facts.plan.id]);
        return (
          await q.query(
            `INSERT INTO plan (package_id, version, uploaded_by, uploaded_at)
             VALUES ($1, 2, $2, now()) RETURNING *`,
            [facts.pkg, ref.users.pm.id],
          )
        ).rows[0];
      });
      expect(plan2.is_active).toBe(true);
      await expect(
        transaction(db.pool, (q) =>
          q.query('UPDATE plan SET is_active = true WHERE id = $1', [facts.plan.id]),
        ),
      ).rejects.toMatchObject({ code: 'RT010' });
    });
  });
});
