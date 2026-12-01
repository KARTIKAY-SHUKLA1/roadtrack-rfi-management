// Who may do what on /api/v1/rfis (ARCHITECTURE §7, §15; BR-61, DEC-29),
// and the M3 request-security layers on the new routes: session (401),
// Origin (403), JSON only (415), CSRF (403), strict bodies (no mass
// assignment). Identity, role and company always come from the session.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { Client, ORIGIN } from '../auth/support.js';
import {
  NOT_FOUND_BODY,
  RFIS,
  createDraft,
  expectError,
  rfiIn,
  rfiRow,
  setupRfiEnv,
  snapshot,
} from './support.js';

describe.skipIf(!TEST_URL)('RFI scope, roles and request security', () => {
  let env;

  beforeAll(async () => {
    env = await setupRfiEnv();
  });

  afterAll(async () => {
    await env?.close();
  });

  describe('create: contractor of the package company only', () => {
    // [user, package, expected status, code]
    const CASES = [
      ['conAlpha', 'PKG-1', 201, null],
      ['conBeta', 'PKG-2', 201, null],
      ['conAlpha', 'PKG-2', 404, 'NOT_FOUND'],
      ['conBeta', 'PKG-1', 404, 'NOT_FOUND'],
      ['eng1', 'PKG-1', 403, 'FORBIDDEN_ROLE'],
      ['eng1', 'PKG-2', 403, 'FORBIDDEN_ROLE'],
      ['eng2', 'PKG-1', 403, 'FORBIDDEN_ROLE'],
      ['eng2', 'PKG-2', 404, 'NOT_FOUND'],
      ['eng3', 'PKG-1', 404, 'NOT_FOUND'],
      ['eng3', 'PKG-2', 403, 'FORBIDDEN_ROLE'],
      ['pm', 'PKG-1', 403, 'FORBIDDEN_ROLE'],
      ['pm', 'PKG-2', 403, 'FORBIDDEN_ROLE'],
      ['admin', 'PKG-1', 403, 'FORBIDDEN_ROLE'],
      ['admin', 'PKG-2', 403, 'FORBIDDEN_ROLE'],
    ];

    it.each(CASES)('%s on %s -> %i %s', async (who, pkg, status, code) => {
      const r = env.nextRange(pkg);
      const before = await snapshot(env);
      const res = await env.api.create(who, {
        packageId: env.pkg[pkg],
        layerId: env.layer.EMBANKMENT,
        from: r.from,
        to: r.to,
      });
      if (status === 201) {
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        expect((await rfiRow(env, res.body.rfi.id)).created_by).toBe(env.users[who].id);
        return;
      }
      expectError(res, status, code);
      if (status === 404) expect(res.body).toEqual(NOT_FOUND_BODY);
      expect(await snapshot(env)).toEqual(before);
    });
  });

  describe('engineer actions need an assignment to the package', () => {
    it('engineer2 (PKG-1 only) cannot see or act on a PKG-2 RFI; engineer3 can', async () => {
      const rfi = await rfiIn(env, 'SUBMITTED', { pkg: 'PKG-2' });
      const body = { expectedVersion: rfi.version, scheduledFor: '2027-03-01T05:00:00Z' };
      const denied = await env.api.act('eng2', rfi.id, 'schedule', body);
      expect(denied.status).toBe(404);
      expect(denied.body).toEqual(NOT_FOUND_BODY);
      expect((await env.api.get('eng2', rfi.id)).status).toBe(404);
      const ok = await env.api.act('eng3', rfi.id, 'schedule', body);
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      // engineer1 is assigned to both packages
      const next = await env.api.act('eng1', rfi.id, 'inspect', {
        expectedVersion: rfi.version + 1,
        inspectionNotes: 'ok',
      });
      expect(next.status, JSON.stringify(next.body)).toBe(200);
    });
  });

  describe('unauthenticated', () => {
    let draftId;
    beforeAll(async () => {
      draftId = (await createDraft(env)).id;
    });

    it.each([
      () => `${RFIS}`,
      () => `${RFIS}?packageId=1`,
      () => `${RFIS}/${draftId}`,
      () => `${RFIS}/00000000-0000-4000-8000-000000000000`,
      () => `${RFIS}/abc`,
    ])('GET %# -> 401 (no existence or validation leak)', async (path) => {
      const res = await request(env.app).get(path());
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    });

    it.each([
      ['post', () => RFIS],
      ['patch', () => `${RFIS}/${draftId}`],
      ['post', () => `${RFIS}/${draftId}/submit`],
      ['post', () => `${RFIS}/${draftId}/approve`],
      ['post', () => `${RFIS}/${draftId}/revise`],
    ])('%s %# with an anonymous CSRF token -> 401, nothing written', async (method, path) => {
      const anon = new Client(env.app);
      await anon.fetchCsrf();
      const before = await snapshot(env, draftId);
      const res = await anon.write(method, path(), {
        expectedVersion: 0,
        packageId: env.pkg['PKG-1'],
        layerId: env.layer.EMBANKMENT,
        from: '0+000',
        to: '0+010',
      });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
      expect(await snapshot(env, draftId)).toEqual(before);
    });

    it('a write without any CSRF token -> 403 CSRF_TOKEN_INVALID', async () => {
      const anon = new Client(env.app);
      const res = await anon.post(`${RFIS}/${draftId}/submit`, { expectedVersion: 0 });
      expectError(res, 403, 'CSRF_TOKEN_INVALID');
    });
  });

  describe('signed-in request security on writes', () => {
    /** One write per route, each valid apart from the header under test. */
    const routes = () => [
      ['create', 'post', RFIS, () => ({ ...createBody() })],
      ['edit', 'patch', `${RFIS}/{id}`, () => ({ expectedVersion: 0, description: 'x' })],
      ['submit', 'post', `${RFIS}/{id}/submit`, () => ({ expectedVersion: 0 })],
      ['revise', 'post', `${RFIS}/{id}/revise`, () => ({ expectedVersion: 0 })],
    ];
    const createBody = () => {
      const r = env.nextRange();
      return { packageId: env.pkg['PKG-1'], layerId: env.layer.EMBANKMENT, from: r.from, to: r.to };
    };

    async function check(options, status, code) {
      for (const [, method, template, makeBody] of routes()) {
        const draft = await createDraft(env);
        const path = template.replace('{id}', draft.id);
        const before = await snapshot(env, draft.id);
        const res = await env.as.conAlpha.write(method, path, makeBody(), options);
        expectError(res, status, code);
        expect(await snapshot(env, draft.id)).toEqual(before);
      }
    }

    it('missing CSRF token -> 403 CSRF_TOKEN_INVALID', () =>
      check({ csrf: null }, 403, 'CSRF_TOKEN_INVALID'));

    it('a forged CSRF token -> 403 CSRF_TOKEN_INVALID', () =>
      check({ csrf: 'forged.token' }, 403, 'CSRF_TOKEN_INVALID'));

    it('a foreign Origin -> 403 ORIGIN_NOT_ALLOWED', () =>
      check({ headers: { Origin: 'https://evil.example' } }, 403, 'ORIGIN_NOT_ALLOWED'));

    it('Origin "null" -> 403 ORIGIN_NOT_ALLOWED', () =>
      check({ headers: { Origin: 'null' } }, 403, 'ORIGIN_NOT_ALLOWED'));

    it('a non-JSON body -> 415 UNSUPPORTED_MEDIA_TYPE', () =>
      check({ headers: { 'Content-Type': 'text/plain' } }, 415, 'UNSUPPORTED_MEDIA_TYPE'));

    it('a form-encoded body -> 415 UNSUPPORTED_MEDIA_TYPE', () =>
      check(
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        415,
        'UNSUPPORTED_MEDIA_TYPE',
      ));

    it('malformed JSON -> 400 INVALID_JSON', async () => {
      const draft = await createDraft(env);
      const c = env.as.conAlpha;
      const res = await request(env.app)
        .post(`${RFIS}/${draft.id}/submit`)
        .set('Origin', ORIGIN)
        .set('Content-Type', 'application/json')
        .set('X-CSRF-Token', c.csrfToken)
        .set('Cookie', c.cookieHeader())
        .send('{"expectedVersion": 0');
      expectError(res, 400, 'INVALID_JSON');
    });
  });

  describe('mass assignment: protected fields are refused and never applied', () => {
    it.each([
      ['status', 'APPROVED'],
      ['version', 10],
      ['createdById', 'eng1'],
      ['packageId', 2],
      ['layerId', 2],
      ['serial', 99],
      ['revision', 3],
      ['decidedById', 'eng1'],
    ])('PATCH with %s -> 400, row unchanged', async (field, value) => {
      const draft = await createDraft(env);
      const v = value === 'eng1' ? env.users.eng1.id : value;
      const before = await snapshot(env, draft.id);
      const res = await env.api.patch('conAlpha', draft.id, {
        expectedVersion: 0,
        description: 'harmless',
        [field]: v,
      });
      expectError(res, 400, 'VALIDATION');
      expect(await snapshot(env, draft.id)).toEqual(before);
    });

    it.each([
      ['submit', 'DRAFT', 'conAlpha', { status: 'APPROVED' }],
      ['submit', 'DRAFT', 'conAlpha', { version: 9 }],
      ['approve', 'INSPECTED', 'eng1', { decidedById: '00000000-0000-4000-8000-000000000000' }],
      ['approve', 'INSPECTED', 'eng1', { range: { start: 0, end: 10 } }],
      ['reject', 'INSPECTED', 'eng1', { reason: 'r', status: 'APPROVED' }],
      ['inspect', 'SCHEDULED', 'eng1', { inspectionNotes: 'n', inspectedById: 'x' }],
      [
        'schedule',
        'SUBMITTED',
        'eng1',
        { scheduledFor: '2027-01-01T00:00:00Z', scheduledById: 'x' },
      ],
    ])('%s on %s with extra %o -> 400, row unchanged', async (action, status, who, extra) => {
      const rfi = await rfiIn(env, status);
      const before = await snapshot(env, rfi.id);
      const res = await env.api.act(who, rfi.id, action, {
        expectedVersion: rfi.version,
        ...extra,
      });
      expectError(res, 400, 'VALIDATION');
      expect(await snapshot(env, rfi.id)).toEqual(before);
    });

    it('the actor comes from the session: a contractor of company Beta cannot create for Alpha by naming it', async () => {
      const r = env.nextRange();
      const res = await env.api.create('conBeta', {
        packageId: env.pkg['PKG-1'],
        layerId: env.layer.EMBANKMENT,
        from: r.from,
        to: r.to,
        companyId: 1,
      });
      expect(res.status).toBe(400);
    });
  });
});
