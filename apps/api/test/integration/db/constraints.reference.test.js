// Reference data: DB3 relationship rules (contractor companies, engineer
// role and assignments), DB9 (company kind immutable, layer order frozen
// once RFIs exist -> RT013), DB8 / DB14 keys and CHECKs, foreign keys.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import { command, createRfi, seedReference, transaction } from '../support/facts.js';

describe.skipIf(!TEST_URL)('reference data (DB3, DB8, DB9, DB14)', () => {
  let db;
  let ref;
  beforeAll(async () => {
    db = await createTestDatabase();
    ref = await seedReference(db.pool);
  });
  afterAll(async () => db?.drop());

  const tx = (fn) => transaction(db.pool, fn);
  const insertUser = (q, { email, role, companyId }) =>
    q.query(
      `INSERT INTO app_user (email, password_hash, name, role, company_id)
       VALUES ($1, 'hash', 'Someone', $2, $3) RETURNING *`,
      [email, role, companyId],
    );
  const insertPackage = (q, { code, companyId, startM = 0, endM = 20000 }) =>
    q.query(
      `INSERT INTO package (project_id, code, name, contractor_company_id, start_m, end_m)
       VALUES ($1, $2, 'Package', $3, $4, $5) RETURNING *`,
      [ref.project.id, code, companyId, startM, endM],
    );

  describe('companies and packages', () => {
    it('accepts a package of a CONTRACTOR company and refuses a CLIENT one (RT005)', async () => {
      const { rows } = await tx((q) =>
        insertPackage(q, { code: 'PKG-OK', companyId: ref.companies.otherContractor.id }),
      );
      expect(rows[0].start_m).toBe(0);
      await expect(
        tx((q) => insertPackage(q, { code: 'PKG-BAD', companyId: ref.companies.client.id })),
      ).rejects.toMatchObject({ code: 'RT005' });
      await expect(
        tx((q) =>
          q.query('UPDATE package SET contractor_company_id = $2 WHERE id = $1', [
            rows[0].id,
            ref.companies.client.id,
          ]),
        ),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it('refuses bounds other than 0-20000, duplicate codes and unknown companies', async () => {
      const companyId = ref.companies.contractor.id;
      await expect(
        tx((q) => insertPackage(q, { code: 'PKG-SHORT', companyId, endM: 10000 })),
      ).rejects.toMatchObject({ code: '23514', constraint: 'package_bounds_ck' });
      await expect(
        tx((q) => insertPackage(q, { code: 'pkg-lower', companyId })),
      ).rejects.toMatchObject({ code: '23514', constraint: 'package_code_ck' });
      await tx((q) => insertPackage(q, { code: 'PKG-DUP', companyId }));
      await expect(
        tx((q) => insertPackage(q, { code: 'PKG-DUP', companyId })),
      ).rejects.toMatchObject({ code: '23505', constraint: 'package_code_key' });
      await expect(
        tx((q) => insertPackage(q, { code: 'PKG-NOCO', companyId: 999999 })),
      ).rejects.toMatchObject({ code: '23503', constraint: 'package_contractor_company_id_fkey' });
    });

    it('keeps a company kind immutable (RT013) while its name may change', async () => {
      const err = await tx((q) =>
        q.query(`UPDATE company SET kind = 'CLIENT' WHERE id = $1`, [ref.companies.contractor.id]),
      ).catch((e) => e);
      expect(err).toMatchObject({ code: 'RT013' });
      expect(err.message).toMatch(/kind of company .* is immutable \(CONTRACTOR -> CLIENT\)/);
      await tx((q) =>
        q.query(`UPDATE company SET name = 'Acme Roadworks Ltd' WHERE id = $1`, [
          ref.companies.contractor.id,
        ]),
      );
    });
  });

  describe('users and engineer assignments', () => {
    it('accepts a contractor of a CONTRACTOR company, refuses a CLIENT one (RT005)', async () => {
      await tx((q) =>
        insertUser(q, {
          email: 'c1@example.test',
          role: 'CONTRACTOR',
          companyId: ref.companies.contractor.id,
        }),
      );
      await expect(
        tx((q) =>
          insertUser(q, {
            email: 'c2@example.test',
            role: 'CONTRACTOR',
            companyId: ref.companies.client.id,
          }),
        ),
      ).rejects.toMatchObject({ code: 'RT005' });
      await expect(
        tx((q) =>
          q.query('UPDATE app_user SET company_id = $2 WHERE id = $1', [
            ref.users.contractor.id,
            ref.companies.client.id,
          ]),
        ),
      ).rejects.toMatchObject({ code: 'RT005' });
    });

    it('refuses a contractor without a company, bad emails and unknown companies', async () => {
      await expect(
        tx((q) => insertUser(q, { email: 'c3@example.test', role: 'CONTRACTOR', companyId: null })),
      ).rejects.toMatchObject({ code: '23514', constraint: 'app_user_contractor_company_ck' });
      await expect(
        tx((q) => insertUser(q, { email: 'Upper@Example.test', role: 'ADMIN', companyId: null })),
      ).rejects.toMatchObject({ code: '23514', constraint: 'app_user_email_ck' });
      await expect(
        tx((q) =>
          insertUser(q, { email: 'engineer@example.test', role: 'ADMIN', companyId: null }),
        ),
      ).rejects.toMatchObject({ code: '23505', constraint: 'app_user_email_key' });
      await expect(
        tx((q) => insertUser(q, { email: 'c4@example.test', role: 'ENGINEER', companyId: 999999 })),
      ).rejects.toMatchObject({ code: '23503', constraint: 'app_user_company_id_fkey' });
    });

    it('assigns only ENGINEERs to packages (RT005)', async () => {
      for (const user of [ref.users.pm, ref.users.contractor, ref.users.admin]) {
        await expect(
          tx((q) =>
            q.query('INSERT INTO package_engineer (package_id, user_id) VALUES ($1, $2)', [
              ref.packageId,
              user.id,
            ]),
          ),
        ).rejects.toMatchObject({ code: 'RT005' });
      }
      await tx((q) =>
        q.query('INSERT INTO package_engineer (package_id, user_id) VALUES ($1, $2)', [
          ref.packageId,
          ref.users.outsider.id,
        ]),
      );
      await tx((q) =>
        q.query('DELETE FROM package_engineer WHERE package_id = $1 AND user_id = $2', [
          ref.packageId,
          ref.users.outsider.id,
        ]),
      );
    });

    it('refuses changing the role of an assigned engineer until unassigned (RT005)', async () => {
      const { engineer2 } = ref.users;
      const demote = (q) =>
        q.query(`UPDATE app_user SET role = 'PROJECT_MANAGER' WHERE id = $1`, [engineer2.id]);
      await expect(tx(demote)).rejects.toMatchObject({ code: 'RT005' });
      await transaction(
        db.pool,
        async (q) => {
          await q.query('DELETE FROM package_engineer WHERE user_id = $1', [engineer2.id]);
          await demote(q);
        },
        { commit: false },
      );
    });
  });

  describe('layer order (RT013)', () => {
    it('can still change while no RFI exists', async () => {
      await transaction(
        db.pool,
        async (q) => {
          await q.query(
            `INSERT INTO layer (code, name, sequence) VALUES ('PRIME', 'Prime coat', 7)`,
          );
          await q.query(`UPDATE layer SET sequence = 70 WHERE code = 'PRIME'`);
          await q.query(`DELETE FROM layer WHERE code = 'PRIME'`);
        },
        { commit: false },
      );
      await expect(
        tx((q) => q.query(`INSERT INTO layer (code, name, sequence) VALUES ('X', 'x', 0)`)),
      ).rejects.toMatchObject({ code: '23514', constraint: 'layer_sequence_ck' });
      await expect(
        tx((q) => q.query(`INSERT INTO layer (code, name, sequence) VALUES ('X', 'x', 3)`)),
      ).rejects.toMatchObject({ code: '23505', constraint: 'layer_sequence_key' });
    });

    it('is frozen once an RFI exists; only names may change', async () => {
      await command(db.pool, { packageId: ref.packageId, actorId: ref.users.contractor.id }, (q) =>
        createRfi(q, {
          packageId: ref.packageId,
          layerId: ref.layers.GSB.id,
          startM: 0,
          endM: 100,
        }),
      );
      const statements = [
        `INSERT INTO layer (code, name, sequence) VALUES ('PRIME', 'Prime coat', 7)`,
        `UPDATE layer SET sequence = 60 WHERE code = 'BC'`,
        `UPDATE layer SET code = 'BC2' WHERE code = 'BC'`,
        `DELETE FROM layer WHERE code = 'BC'`,
      ];
      for (const sql of statements) {
        const err = await tx((q) => q.query(sql)).catch((e) => e);
        expect(err).toMatchObject({ code: 'RT013' });
        expect(err.message).toMatch(/^DB9: layer order is frozen once RFIs exist/);
      }
      await tx((q) => q.query(`UPDATE layer SET name = 'Bituminous concrete' WHERE code = 'BC'`));
    });
  });

  describe('plans (DB14)', () => {
    it('allows one active plan per package (23P01 plan_one_active)', async () => {
      const insert = (version) => (q) =>
        q.query(
          `INSERT INTO plan (package_id, version, uploaded_by, uploaded_at) VALUES ($1, $2, $3, now())`,
          [ref.packageId, version, ref.users.pm.id],
        );
      await tx(insert(1));
      await expect(tx(insert(2))).rejects.toMatchObject({
        code: '23P01',
        constraint: 'plan_one_active',
      });
    });
  });
});
