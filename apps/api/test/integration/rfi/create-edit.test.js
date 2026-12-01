// Creating and editing DRAFT RFIs (ARCHITECTURE §7, §16; BR-01, BR-11,
// BR-13): POST /rfis and PATCH /rfis/:id, input validation (strict bodies,
// chainage text, ranges), optimistic versions (expectedVersion -> 409
// STALE_RFI with the current version) and the audit of an edit.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import {
  RFIS,
  auditRows,
  ch,
  createDraft,
  expectError,
  historyRows,
  istTime,
  rfiIn,
  rfiRow,
  setupRfiEnv,
  snapshot,
} from './support.js';

describe.skipIf(!TEST_URL)('RFI create and edit', () => {
  let env;

  beforeAll(async () => {
    env = await setupRfiEnv();
  });

  afterAll(async () => {
    await env?.close();
  });

  const body = (overrides = {}) => {
    const r = env.nextRange();
    return {
      packageId: env.pkg['PKG-1'],
      layerId: env.layer.EMBANKMENT,
      from: r.from,
      to: r.to,
      ...overrides,
    };
  };

  describe('POST /rfis', () => {
    it('creates a DRAFT v0 with 201, Location and the detail body', async () => {
      const input = body({ description: '  Fill between drains  ' });
      const res = await env.api.create('conAlpha', input);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const rfi = res.body.rfi;
      expect(res.headers.location).toBe(`${RFIS}/${rfi.id}`);
      expect(rfi.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(rfi).toMatchObject({
        status: 'DRAFT',
        version: 0,
        revision: 0,
        origin: 'NEW',
        packageId: env.pkg['PKG-1'],
        packageCode: 'PKG-1',
        layer: { id: env.layer.EMBANKMENT, code: 'EMBANKMENT' },
        chainage: { from: input.from, to: input.to },
        lengthM: 100,
        description: 'Fill between drains',
        parentId: null,
        rootId: rfi.id,
        createdAt: env.clock.last.toISOString(),
        updatedAt: env.clock.last.toISOString(),
        allowedActions: ['edit', 'submit'],
      });
      expect(rfi.number).toBe(`PKG-1/EMBANKMENT/${String(rfi.serial).padStart(4, '0')}`);
      const row = await rfiRow(env, rfi.id);
      expect(row).toMatchObject({
        status: 'DRAFT',
        version: 0,
        description: 'Fill between drains',
        created_by: env.users.conAlpha.id,
        root_rfi_id: rfi.id,
      });
    });

    it('description is optional (empty) and may be up to 2000 characters', async () => {
      const a = await createDraft(env);
      expect(a.description).toBe('');
      const b = await createDraft(env, { description: 'x'.repeat(2000) });
      expect(b.description).toHaveLength(2000);
    });

    it('the whole package is allowed: 0+000-20+000', async () => {
      const res = await env.api.create('conAlpha', {
        packageId: env.pkg['PKG-1'],
        layerId: env.layer.BC,
        from: '0+000',
        to: '20+000',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    });

    it.each([
      ['unknown field status', { status: 'APPROVED' }],
      ['unknown field version', { version: 5 }],
      ['unknown field createdById', { createdById: '00000000-0000-4000-8000-000000000000' }],
      ['unknown field serial', { serial: 1 }],
      ['unknown field id', { id: '00000000-0000-4000-8000-000000000000' }],
      ['description too long', { description: 'x'.repeat(2001) }],
      ['description not text', { description: 5 }],
      ['packageId as text', { packageId: '1' }],
      ['packageId missing', { packageId: undefined }],
      ['layerId zero', { layerId: 0 }],
      ['layerId fractional', { layerId: 1.5 }],
      ['from missing', { from: undefined }],
      ['from malformed', { from: '10+50' }],
      ['from as metres', { from: 100 }],
      ['to malformed', { to: '10.500' }],
      ['to before from', { from: '1+100', to: '1+000' }],
      ['empty range', { from: '1+000', to: '1+000' }],
    ])('%s -> 400 VALIDATION, nothing written', async (_label, overrides) => {
      const before = await snapshot(env);
      const res = await env.api.create('conAlpha', body(overrides));
      expectError(res, 400, 'VALIDATION');
      expect(await snapshot(env)).toEqual(before);
    });

    it('unknown layer -> 400 VALIDATION', async () => {
      const before = await snapshot(env);
      const res = await env.api.create('conAlpha', body({ layerId: 99999 }));
      const error = expectError(res, 400, 'VALIDATION');
      expect(error.message).toBe('Unknown layer.');
      expect(await snapshot(env)).toEqual(before);
    });

    it('unknown package -> 404', async () => {
      const res = await env.api.create('conAlpha', body({ packageId: 99999 }));
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
    });

    it('range beyond the package end -> 422 RANGE_OUTSIDE_PACKAGE', async () => {
      const res = await env.api.create('conAlpha', body({ from: '19+900', to: '20+001' }));
      const error = expectError(res, 422, 'RANGE_OUTSIDE_PACKAGE');
      expect(error.message).toContain('20+000 to 20+001');
    });
  });

  describe('PATCH /rfis/:id', () => {
    it('changes range and description, version+1, audit with old/new values', async () => {
      const r = env.nextRange();
      const draft = await createDraft(env, { range: r, description: 'old' });
      const res = await env.api.patch('conAlpha', draft.id, {
        expectedVersion: 0,
        from: ch(r.start + 10),
        to: ch(r.end + 20),
        description: 'new',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.rfi).toMatchObject({
        version: 1,
        status: 'DRAFT',
        range: { start: r.start + 10, end: r.end + 20 },
        description: 'new',
        updatedAt: env.clock.last.toISOString(),
      });
      const audit = await auditRows(env, draft.id);
      expect(audit.map((a) => a.action)).toEqual(['create', 'edit']);
      expect(audit[1]).toMatchObject({
        actor_id: env.users.conAlpha.id,
        actor_role: 'CONTRACTOR',
        old_value: { range: { start: r.start, end: r.end }, description: 'old', version: 0 },
        new_value: {
          range: { start: r.start + 10, end: r.end + 20 },
          description: 'new',
          version: 1,
        },
      });
      // an edit is not a status change
      expect(await historyRows(env, draft.id)).toHaveLength(1);
    });

    it('description only, then range only', async () => {
      const r = env.nextRange();
      const draft = await createDraft(env, { range: r, description: 'a' });
      let res = await env.api.patch('conAlpha', draft.id, { expectedVersion: 0, description: '' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.rfi).toMatchObject({ version: 1, description: '' });
      res = await env.api.patch('conAlpha', draft.id, {
        expectedVersion: 1,
        from: r.from,
        to: ch(r.end - 50),
      });
      expect(res.status).toBe(200);
      expect(res.body.rfi).toMatchObject({ version: 2, description: '', lengthM: 50 });
      const audit = await auditRows(env, draft.id);
      expect(audit[1].old_value).toEqual({ description: 'a', version: 0 });
      expect(audit[1].new_value).toEqual({ description: '', version: 1 });
      expect(audit[2].old_value).toEqual({ range: { start: r.start, end: r.end }, version: 1 });
    });

    it.each(['SUBMITTED', 'SCHEDULED', 'INSPECTED', 'APPROVED', 'REJECTED'])(
      'edit of a %s RFI -> 409 INVALID_TRANSITION, nothing written',
      async (status) => {
        const rfi = await rfiIn(env, status);
        const before = await snapshot(env, rfi.id);
        const res = await env.api.patch('conAlpha', rfi.id, {
          expectedVersion: rfi.version,
          description: 'too late',
        });
        expectError(res, 409, 'INVALID_TRANSITION');
        expect(await snapshot(env, rfi.id)).toEqual(before);
      },
    );

    it.each([
      ['from without to', { from: '0+000' }],
      ['to without from', { to: '0+100' }],
      ['nothing to change', {}],
      ['description too long', { description: 'y'.repeat(2001) }],
      ['malformed chainage', { from: '0+0', to: '0+100' }],
      ['reversed range', { from: '0+100', to: '0+000' }],
      ['unknown field status', { description: 'x', status: 'APPROVED' }],
      ['unknown field version', { description: 'x', version: 9 }],
      ['unknown field packageId', { description: 'x', packageId: 2 }],
      ['unknown field layerId', { description: 'x', layerId: 2 }],
      ['unknown field createdById', { description: 'x', createdById: 'someone' }],
      ['unknown field startM', { startM: 0, endM: 10 }],
    ])('%s -> 400 VALIDATION, nothing applied', async (_label, input) => {
      const draft = await createDraft(env);
      const before = await snapshot(env, draft.id);
      const res = await env.api.patch('conAlpha', draft.id, { expectedVersion: 0, ...input });
      expectError(res, 400, 'VALIDATION');
      expect(await snapshot(env, draft.id)).toEqual(before);
    });

    it('a range outside the package -> 422 RANGE_OUTSIDE_PACKAGE', async () => {
      const draft = await createDraft(env);
      const before = await snapshot(env, draft.id);
      const res = await env.api.patch('conAlpha', draft.id, {
        expectedVersion: 0,
        from: '19+990',
        to: '20+010',
      });
      expectError(res, 422, 'RANGE_OUTSIDE_PACKAGE');
      expect(await snapshot(env, draft.id)).toEqual(before);
    });

    it.each([
      ['eng1', 403, 'FORBIDDEN_ROLE'],
      ['pm', 403, 'FORBIDDEN_ROLE'],
      ['admin', 403, 'FORBIDDEN_ROLE'],
      ['conBeta', 404, 'NOT_FOUND'],
      ['eng3', 404, 'NOT_FOUND'],
    ])('edit by %s -> %i %s', async (who, status, code) => {
      const draft = await createDraft(env);
      const before = await snapshot(env, draft.id);
      expectError(
        await env.api.patch(who, draft.id, { expectedVersion: 0, description: 'mine now' }),
        status,
        code,
      );
      expect(await snapshot(env, draft.id)).toEqual(before);
    });

    it('unknown and malformed ids -> 404', async () => {
      for (const id of ['00000000-0000-4000-8000-000000000000', 'abc', '1']) {
        const res = await env.api.patch('conAlpha', id, { expectedVersion: 0, description: 'x' });
        expect(res.status, id).toBe(404);
      }
    });
  });

  describe('expectedVersion', () => {
    it('stale -> 409 STALE_RFI with currentVersion and who/what/when of the last change', async () => {
      const draft = await createDraft(env);
      const edit = await env.api.patch('conAlpha', draft.id, {
        expectedVersion: 0,
        description: 'v1',
      });
      expect(edit.status).toBe(200);
      const editedAt = env.clock.last;
      const before = await snapshot(env, draft.id);
      for (const [label, send] of [
        [
          'edit',
          () => env.api.patch('conAlpha', draft.id, { expectedVersion: 0, description: 'x' }),
        ],
        ['submit', () => env.api.act('conAlpha', draft.id, 'submit', { expectedVersion: 0 })],
        ['future', () => env.api.act('conAlpha', draft.id, 'submit', { expectedVersion: 5 })],
      ]) {
        const error = expectError(await send(), 409, 'STALE_RFI');
        expect(error.message, label).toBe(
          `Already edited by Arjun Contractor at ${istTime(editedAt)} IST. Reload the RFI to see the current state.`,
        );
        expect(error.details).toEqual({
          currentVersion: 1,
          status: 'DRAFT',
          lastChange: { action: 'edit', by: 'Arjun Contractor', at: editedAt.toISOString() },
        });
      }
      expect(await snapshot(env, draft.id)).toEqual(before);
    });

    it('a fresh draft with a wrong version reports its creation', async () => {
      const draft = await createDraft(env);
      const error = expectError(
        await env.api.act('conAlpha', draft.id, 'submit', { expectedVersion: 1 }),
        409,
        'STALE_RFI',
      );
      expect(error.message).toMatch(/^Already created by Arjun Contractor at \d\d:\d\d:\d\d IST\./);
      expect(error.details.currentVersion).toBe(0);
    });

    it.each([
      ['missing', {}],
      ['text', { expectedVersion: '0' }],
      ['negative', { expectedVersion: -1 }],
      ['fractional', { expectedVersion: 0.5 }],
      ['null', { expectedVersion: null }],
    ])('expectedVersion %s -> 400 on every command', async (_label, version) => {
      const draft = await createDraft(env);
      const before = await snapshot(env, draft.id);
      expectError(
        await env.api.patch('conAlpha', draft.id, { ...version, description: 'x' }),
        400,
        'VALIDATION',
      );
      expectError(await env.api.act('conAlpha', draft.id, 'submit', version), 400, 'VALIDATION');
      expectError(await env.api.act('conAlpha', draft.id, 'revise', version), 400, 'VALIDATION');
      expectError(await env.api.act('eng1', draft.id, 'approve', version), 400, 'VALIDATION');
      expect(await snapshot(env, draft.id)).toEqual(before);
    });
  });
});
