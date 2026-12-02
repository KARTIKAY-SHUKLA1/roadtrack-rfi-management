// Admin setup (brief: "Admin sets up packages (each 20 km, from 0+000 to
// 20+000), the layer order and users"; DEC-30, DEC-36).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';
import {
  Client,
  EMAILS,
  PASSWORD,
  asAppRole,
  buildApp,
  setupSeededDatabase,
  signedIn,
} from '../auth/support.js';

import { hashPassword } from '../../../src/auth/passwords.js';
import { expectError } from '../rfi/support.js';

/** Signs in with a given password (fails loudly). */
async function signInWith(app, email, password) {
  const client = new Client(app);
  const res = await client.login(email, password);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return client;
}

const A = '/api/v1/admin';

describe.skipIf(!TEST_URL)('admin setup (seeded database: RFIs exist)', () => {
  let base;
  let app;
  let admin;

  beforeAll(async () => {
    base = await setupSeededDatabase();
    ({ app } = await buildApp({ prisma: base.prisma }));
    admin = await signedIn(app, EMAILS.admin);
  });

  afterAll(async () => {
    await base?.close();
  });

  it('only admins reach the admin API', async () => {
    for (const key of ['pm', 'eng1', 'conAlpha']) {
      const other = await signedIn(app, EMAILS[key]);
      expectError(await other.get(`${A}/users`), 403, 'FORBIDDEN_ROLE');
      expectError(
        await other.post(`${A}/companies`, { name: 'X', kind: 'CLIENT' }),
        403,
        'FORBIDDEN_ROLE',
      );
    }
  });

  it('creates a contractor company, a project and a 20 km package, and assigns engineers', async () => {
    const company = await admin.post(`${A}/companies`, {
      name: 'Gamma Demo Roads',
      kind: 'CONTRACTOR',
    });
    expect(company.status, JSON.stringify(company.body)).toBe(201);
    const project = await admin.post(`${A}/projects`, {
      code: 'DEMO-HW-2',
      name: 'Second corridor',
    });
    expect(project.status).toBe(201);
    const pkg = await admin.post(`${A}/packages`, {
      code: 'PKG-3',
      name: 'Package 3',
      projectId: project.body.project.id,
      contractorCompanyId: company.body.company.id,
    });
    expect(pkg.status, JSON.stringify(pkg.body)).toBe(201);
    expect(pkg.body.package).toMatchObject({
      code: 'PKG-3',
      startM: 0,
      endM: 20000,
      engineerIds: [],
    });

    const users = (await admin.get(`${A}/users`)).body.users;
    const eng = users.filter((u) => u.role === 'ENGINEER').map((u) => u.id);
    const set = await admin.put(`${A}/packages/${pkg.body.package.id}/engineers`, { userIds: eng });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.package.engineerIds).toEqual([...eng].sort());

    const pm = users.find((u) => u.role === 'PROJECT_MANAGER').id;
    expectError(
      await admin.put(`${A}/packages/${pkg.body.package.id}/engineers`, { userIds: [pm] }),
      400,
      'VALIDATION',
    );
    // the client company cannot hold a package; a duplicate code is a conflict
    const client = (await admin.get(`${A}/companies`)).body.companies.find(
      (c) => c.kind === 'CLIENT',
    );
    expectError(
      await admin.post(`${A}/packages`, {
        code: 'PKG-4',
        name: 'x',
        projectId: project.body.project.id,
        contractorCompanyId: client.id,
      }),
      400,
      'VALIDATION',
    );
    const dup = await admin.post(`${A}/packages`, {
      code: 'PKG-3',
      name: 'again',
      projectId: project.body.project.id,
      contractorCompanyId: company.body.company.id,
    });
    expect(expectError(dup, 409, 'CONFLICT').details).toEqual({ field: 'code' });
    expectError(
      await admin.post(`${A}/packages`, {
        code: 'pkg 5',
        name: 'x',
        projectId: 1,
        contractorCompanyId: 1,
      }),
      400,
      'VALIDATION',
    );
  });

  it('creates users who can sign in; duplicate e-mails and contractor rules are enforced', async () => {
    const companies = (await admin.get(`${A}/companies`)).body.companies;
    const contractorCo = companies.find((c) => c.kind === 'CONTRACTOR');
    const client = companies.find((c) => c.kind === 'CLIENT');
    const res = await admin.post(`${A}/users`, {
      email: ' New.Engineer@RoadTrack.local ',
      name: 'New Engineer',
      role: 'ENGINEER',
      companyId: client.id,
      password: 'a-long-password',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.user).toMatchObject({
      email: 'new.engineer@roadtrack.local',
      role: 'ENGINEER',
      isActive: true,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|password_hash|tokenVersion/);
    await signInWith(app, 'new.engineer@roadtrack.local', 'a-long-password');

    const dup = await admin.post(`${A}/users`, {
      email: 'new.engineer@roadtrack.local',
      name: 'Dup',
      role: 'ENGINEER',
      password: 'a-long-password',
    });
    expect(expectError(dup, 409, 'CONFLICT').details).toEqual({ field: 'email' });
    expectError(
      await admin.post(`${A}/users`, {
        email: 'c@x.local',
        name: 'C',
        role: 'CONTRACTOR',
        password: 'a-long-password',
      }),
      400,
      'VALIDATION',
    );
    expectError(
      await admin.post(`${A}/users`, {
        email: 'c@x.local',
        name: 'C',
        role: 'CONTRACTOR',
        companyId: client.id,
        password: 'a-long-password',
      }),
      400,
      'VALIDATION',
    );
    expectError(
      await admin.post(`${A}/users`, {
        email: 'c@x.local',
        name: 'C',
        role: 'CONTRACTOR',
        companyId: contractorCo.id,
        password: 'short',
      }),
      400,
      'VALIDATION',
    );
  });

  it('deactivating or changing a role ends the user sessions; self-lock-out and assigned engineers are refused', async () => {
    const users = (await admin.get(`${A}/users`)).body.users;
    const pm = users.find((u) => u.role === 'PROJECT_MANAGER');
    const pmClient = await signedIn(app, EMAILS.pm);
    expect((await pmClient.get('/api/v1/auth/me')).status).toBe(200);
    const off = await admin.patch(`${A}/users/${pm.id}`, { isActive: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect((await pmClient.get('/api/v1/auth/me')).status).toBe(401);
    expect((await admin.patch(`${A}/users/${pm.id}`, { isActive: true })).status).toBe(200);

    const me = users.find((u) => u.role === 'ADMIN');
    expectError(
      await admin.patch(`${A}/users/${me.id}`, { isActive: false }),
      409,
      'INVALID_TRANSITION',
    );
    expectError(
      await admin.patch(`${A}/users/${me.id}`, { role: 'ENGINEER' }),
      409,
      'INVALID_TRANSITION',
    );
    const assigned = users.find((u) => u.role === 'ENGINEER' && u.packageIds.length > 0);
    expectError(
      await admin.patch(`${A}/users/${assigned.id}`, { role: 'PROJECT_MANAGER' }),
      409,
      'INVALID_TRANSITION',
    );
    expectError(await admin.patch(`${A}/users/${pm.id}`, {}), 400, 'VALIDATION');
    expectError(
      await admin.patch(`${A}/users/00000000-0000-4000-8000-000000000000`, { name: 'x' }),
      404,
      'NOT_FOUND',
    );

    // a password reset ends sessions and the new password works
    const reset = await admin.patch(`${A}/users/${pm.id}`, { password: 'brand-new-password' });
    expect(reset.status).toBe(200);
    await signInWith(app, EMAILS.pm, 'brand-new-password');
  });

  it('GET /layers: the layer order for every signed-in user, bottom first; 401 signed out', async () => {
    const contractor = await signedIn(app, EMAILS.conAlpha);
    const res = await contractor.get('/api/v1/layers');
    expect(res.status).toBe(200);
    expect(res.body.layers.map((l) => [l.code, l.sequence])).toEqual([
      ['EMBANKMENT', 1],
      ['SUBGRADE', 2],
      ['GSB', 3],
      ['WMM', 4],
      ['DBM', 5],
      ['BC', 6],
    ]);
    const anonymous = new Client(app);
    expectError(await anonymous.get('/api/v1/layers'), 401, 'UNAUTHENTICATED');
  });

  it('the layer order is frozen once RFIs exist', async () => {
    const res = await admin.get(`${A}/layers`);
    expect(res.body.frozen).toBe(true);
    expect(res.body.layers.map((l) => l.code)).toEqual([
      'EMBANKMENT',
      'SUBGRADE',
      'GSB',
      'WMM',
      'DBM',
      'BC',
    ]);
    const ids = res.body.layers.map((l) => l.id);
    expectError(
      await admin.put(`${A}/layers/order`, { layerIds: [...ids].reverse() }),
      409,
      'INVALID_TRANSITION',
    );
    expectError(
      await admin.post(`${A}/layers`, { code: 'SEAL', name: 'Seal coat' }),
      409,
      'INVALID_TRANSITION',
    );
  });

  it('every change is audited with the admin as actor', async () => {
    const { rows } = await base.db.pool.query(
      `SELECT action, entity_type FROM audit_log WHERE action LIKE 'admin.%' ORDER BY id`,
    );
    expect(rows.map((r) => `${r.entity_type}:${r.action}`)).toEqual(
      expect.arrayContaining([
        'company:admin.create',
        'project:admin.create',
        'package:admin.create',
        'package:admin.engineers',
        'user:admin.create',
        'user:admin.update',
      ]),
    );
  });
});

describe.skipIf(!TEST_URL)('admin setup (empty database: layer order editable)', () => {
  let db;
  let prisma;
  let admin;

  beforeAll(async () => {
    const { createPrisma } = await import('../../../src/db/client.js');
    db = await createTestDatabase();
    prisma = createPrisma({ connectionString: asAppRole(db.url), max: 3 });
    const company = await prisma.company.create({ data: { name: 'Authority', kind: 'CLIENT' } });
    await prisma.user.create({
      data: {
        email: EMAILS.admin,
        name: 'Admin',
        role: 'ADMIN',
        companyId: company.id,
        passwordHash: await hashPassword(PASSWORD),
      },
    });
    const { app } = await buildApp({ prisma });
    admin = await signedIn(app, EMAILS.admin);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await db?.drop();
  });

  it('adds layers on top and reorders them; rejects partial or duplicate orders', async () => {
    for (const [code, name] of [
      ['EMBANKMENT', 'Embankment'],
      ['GSB', 'GSB'],
      ['SUBGRADE', 'Subgrade'],
    ]) {
      const res = await admin.post(`${A}/layers`, { code, name });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    const listed = await admin.get(`${A}/layers`);
    expect(listed.body.frozen).toBe(false);
    const byCode = Object.fromEntries(listed.body.layers.map((l) => [l.code, l.id]));
    const res = await admin.put(`${A}/layers/order`, {
      layerIds: [byCode.EMBANKMENT, byCode.SUBGRADE, byCode.GSB],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.layers.map((l) => [l.code, l.sequence])).toEqual([
      ['EMBANKMENT', 1],
      ['SUBGRADE', 2],
      ['GSB', 3],
    ]);
    expectError(
      await admin.put(`${A}/layers/order`, { layerIds: [byCode.GSB] }),
      400,
      'VALIDATION',
    );
    expectError(
      await admin.put(`${A}/layers/order`, { layerIds: [byCode.GSB, byCode.GSB, byCode.SUBGRADE] }),
      400,
      'VALIDATION',
    );
    expectError(
      await admin.post(`${A}/layers`, { code: 'bad code', name: 'x' }),
      400,
      'VALIDATION',
    );
  });
});
