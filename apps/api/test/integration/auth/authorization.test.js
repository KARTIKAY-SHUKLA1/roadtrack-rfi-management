// Authorisation on /api/v1/packages against the seeded data (ARCHITECTURE
// §15, BR-61, DEC-29): contractors see their company's packages, engineers
// their assigned ones, project managers and admins all. Out of scope is a 404
// identical to "does not exist". Role and scope come from the database, never
// from the request.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import {
  API,
  EMAILS,
  RESPONSE_INTERNALS,
  assertNoSecrets,
  buildApp,
  setupSeededDatabase,
  signedIn,
} from './support.js';

const PACKAGES = `${API}/packages`;
const NOT_FOUND = { error: { code: 'NOT_FOUND', message: 'Not found.' } };

/** What each seeded user may see (seedData.js ASSIGNMENTS and contractors). */
const VISIBLE = {
  admin: ['PKG-1', 'PKG-2'],
  pm: ['PKG-1', 'PKG-2'],
  eng1: ['PKG-1', 'PKG-2'],
  eng2: ['PKG-1'],
  eng3: ['PKG-2'],
  conAlpha: ['PKG-1'],
  conBeta: ['PKG-2'],
};

describe.skipIf(!TEST_URL)('package authorisation', () => {
  let env;
  let app;
  let pkg; // code -> row
  const clients = {};

  beforeAll(async () => {
    env = await setupSeededDatabase();
    ({ app } = await buildApp({ prisma: env.prisma }));
    const { rows } = await env.db.pool.query(
      `SELECT p.id, p.code, p.name, p.start_m, p.end_m, p.contractor_company_id,
              pr.id AS project_id, pr.code AS project_code, pr.name AS project_name,
              c.name AS company_name
         FROM package p JOIN project pr ON pr.id = p.project_id
         JOIN company c ON c.id = p.contractor_company_id`,
    );
    pkg = Object.fromEntries(rows.map((r) => [r.code, r]));
    for (const key of Object.keys(VISIBLE)) clients[key] = await signedIn(app, EMAILS[key]);
  });

  afterAll(async () => {
    await env?.close();
  });

  const expectedBody = (code) => {
    const r = pkg[code];
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      startM: r.start_m,
      endM: r.end_m,
      project: { id: r.project_id, code: r.project_code, name: r.project_name },
      contractorCompany: { id: r.contractor_company_id, name: r.company_name },
    };
  };

  describe('unauthenticated', () => {
    it.each([PACKAGES, `${PACKAGES}/1`, `${PACKAGES}/999999`, `${PACKAGES}/abc`])(
      'GET %s → 401 (no existence or validation leak)',
      async (path) => {
        const res = await request(app).get(path);
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHENTICATED');
      },
    );
  });

  describe.each(Object.entries(VISIBLE))('%s', (key, visible) => {
    it(`GET /packages lists exactly ${visible.join(', ')}`, async () => {
      const res = await clients[key].get(PACKAGES);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ packages: visible.map(expectedBody) });
      assertNoSecrets(res.text, RESPONSE_INTERNALS);
    });

    it('GET /packages/:id of a visible package → 200 with the package', async () => {
      for (const code of visible) {
        const res = await clients[key].get(`${PACKAGES}/${pkg[code].id}`);
        expect(res.status, code).toBe(200);
        expect(res.body).toEqual({ package: expectedBody(code) });
      }
    });

    it('GET /packages/:id of an invisible package → 404 identical to a missing id', async () => {
      const missing = await clients[key].get(`${PACKAGES}/2147483647`);
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual(NOT_FOUND);
      for (const code of ['PKG-1', 'PKG-2'].filter((c) => !visible.includes(c))) {
        const res = await clients[key].get(`${PACKAGES}/${pkg[code].id}`);
        expect(res.status, code).toBe(404);
        expect(res.body).toEqual(missing.body);
        expect(res.text).toBe(missing.text);
        expect(res.headers['content-type']).toBe(missing.headers['content-type']);
      }
    });
  });

  it('the /auth/me scope matches the seeded assignments', async () => {
    const me = await clients.eng1.me();
    expect(me.body.user.packageIds).toEqual(
      [pkg['PKG-1'].id, pkg['PKG-2'].id].sort((a, b) => a - b),
    );
    expect((await clients.conAlpha.me()).body.user).toMatchObject({
      role: 'CONTRACTOR',
      companyId: pkg['PKG-1'].contractor_company_id,
      packageIds: [],
    });
  });

  describe('id validation (signed in)', () => {
    it.each(['abc', '0', '-1', '1.5', '2147483648', '1e99', 'NaN'])(
      'GET /packages/%s → 400 VALIDATION',
      async (id) => {
        const res = await clients.admin.get(`${PACKAGES}/${id}`);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION');
      },
    );
  });

  describe('identity and scope cannot be changed by the request', () => {
    it('query parameters do not widen a contractor’s list', async () => {
      const beta = pkg['PKG-2'].contractor_company_id;
      const res = await clients.conAlpha.get(
        `${PACKAGES}?companyId=${beta}&contractorCompanyId=${beta}&role=ADMIN&packageIds=${pkg['PKG-2'].id}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.packages.map((p) => p.code)).toEqual(['PKG-1']);
    });

    it('headers do not change the role', async () => {
      const res = await clients.conBeta.get(`${PACKAGES}/${pkg['PKG-1'].id}`, {
        'X-Role': 'ADMIN',
        'X-User-Id': (await clients.admin.me()).body.user.id,
      });
      expect(res.status).toBe(404);
    });

    it.each([
      ['patch', '/auth/me'],
      ['put', '/auth/me'],
      ['post', '/auth/me'],
      ['patch', '/packages/1'],
      ['post', '/packages'],
    ])('there is no %s %s route to change identity or scope (404)', async (method, path) => {
      const c = clients.conAlpha;
      const res = await c.write(method, `${API}${path}`, {
        role: 'ADMIN',
        companyId: pkg['PKG-2'].contractor_company_id,
      });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      const me = await c.me();
      expect(me.body.user.role).toBe('CONTRACTOR');
      expect(me.body.user.companyId).toBe(pkg['PKG-1'].contractor_company_id);
    });

    it('the database row is unchanged after those attempts', async () => {
      const { rows } = await env.db.pool.query(
        'SELECT role, company_id, token_version FROM app_user WHERE email = $1',
        [EMAILS.conAlpha],
      );
      expect(rows[0]).toEqual({
        role: 'CONTRACTOR',
        company_id: pkg['PKG-1'].contractor_company_id,
        token_version: 0,
      });
    });
  });
});
