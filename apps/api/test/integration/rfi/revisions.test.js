// Revisions (ARCHITECTURE §8; BR-20, BR-21, BR-22, DB11, DEC-13): revising a
// REJECTED RFI creates the next revision of the same number with the parent's
// range, at most once per rejection; a revision draft may shrink but never
// leave its parent; leftover and rework revisions keep their own limits.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { createRevision, partApprove, revoke, rfiIn as factsRfiIn } from '../support/facts.js';
import {
  NOT_FOUND_BODY,
  advance,
  auditRows,
  ch,
  expectError,
  facts,
  historyRows,
  rfiIn,
  setupRfiEnv,
  snapshot,
} from './support.js';

describe.skipIf(!TEST_URL)('RFI revisions', () => {
  let env;

  beforeAll(async () => {
    env = await setupRfiEnv();
  });

  afterAll(async () => {
    await env?.close();
  });

  const revise = (who, rfi, version = rfi.version) =>
    env.api.act(who, rfi.id, 'revise', { expectedVersion: version });

  it('revise creates R1: same serial and number, parent range and description, DRAFT v0', async () => {
    const r = env.nextRange();
    const parent = await rfiIn(env, 'REJECTED', { range: r, description: 'First attempt' });
    const res = await revise('conAlpha', parent);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const child = res.body.rfi;
    expect(res.headers.location).toBe(`/api/v1/rfis/${child.id}`);
    expect(child).toMatchObject({
      number: `${parent.number}/R1`,
      serial: parent.serial,
      revision: 1,
      origin: 'REJECTION_REVISION',
      status: 'DRAFT',
      version: 0,
      parentId: parent.id,
      rootId: parent.id,
      range: { start: r.start, end: r.end },
      description: 'First attempt',
      createdBy: { id: env.users.conAlpha.id, name: env.users.conAlpha.name },
      allowedActions: ['edit', 'submit'],
    });
    expect(child.revisions.map((x) => [x.number, x.status])).toEqual([
      [parent.number, 'REJECTED'],
      [`${parent.number}/R1`, 'DRAFT'],
    ]);
    // the parent is unchanged
    const after = (await env.api.get('conAlpha', parent.id)).body.rfi;
    expect(after).toMatchObject({ status: 'REJECTED', version: parent.version });
    expect(after.revisions.map((x) => x.id)).toEqual([parent.id, child.id]);

    // audit and history of the new revision
    const audit = await auditRows(env, child.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'revise',
      actor_id: env.users.conAlpha.id,
      new_value: {
        status: 'DRAFT',
        parentId: parent.id,
        revision: 1,
        range: { start: r.start, end: r.end },
      },
    });
    expect((await historyRows(env, child.id)).map((h) => [h.from_status, h.to_status])).toEqual([
      [null, 'DRAFT'],
    ]);
  });

  // §16/§18: allowedActions lists only what the server would accept. Once a
  // rejection has been revised, revise is refused (409, DB11), so it must no
  // longer be offered to the contractor.
  it('an already revised rejection no longer offers revise in allowedActions', async () => {
    const parent = await rfiIn(env, 'REJECTED');
    expect((await env.api.get('conAlpha', parent.id)).body.rfi.allowedActions).toEqual(['revise']);
    expect((await revise('conAlpha', parent)).status).toBe(201);
    const after = (await env.api.get('conAlpha', parent.id)).body.rfi;
    expect(after.allowedActions).toEqual([]);
    expectError(await revise('conAlpha', parent), 409, 'INVALID_TRANSITION');
  });

  it('a second revise of the same rejection -> 409 INVALID_TRANSITION, nothing written', async () => {
    const parent = await rfiIn(env, 'REJECTED');
    expect((await revise('conAlpha', parent)).status).toBe(201);
    const before = await snapshot(env, parent.id);
    const error = expectError(await revise('conAlpha', parent), 409, 'INVALID_TRANSITION');
    expect(error.message).toBe('This rejected RFI was already revised (R1).');
    expect(await snapshot(env, parent.id)).toEqual(before);
  });

  it('numbering continues from the highest revision in the tree (R1 rejected -> R2)', async () => {
    const r = env.nextRange();
    const r0 = await rfiIn(env, 'REJECTED', { range: r });
    const r1 = (await revise('conAlpha', r0)).body.rfi;
    const r1Rejected = await advance(env, r1, 'REJECTED');
    const res = await revise('conAlpha', r1Rejected);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const r2 = res.body.rfi;
    expect(r2).toMatchObject({
      number: `${r0.number}/R2`,
      revision: 2,
      serial: r0.serial,
      parentId: r1.id,
      rootId: r0.id,
      range: { start: r.start, end: r.end },
    });
    expect(r2.revisions.map((x) => x.revision)).toEqual([0, 1, 2]);
    // R0 cannot be revised again either
    expectError(await revise('conAlpha', r0), 409, 'INVALID_TRANSITION');
  });

  it('the revision inherits the shrunk range of an edited parent revision', async () => {
    const r = env.nextRange();
    const r0 = await rfiIn(env, 'REJECTED', { range: r });
    const r1 = (await revise('conAlpha', r0)).body.rfi;
    const patched = await env.api.patch('conAlpha', r1.id, {
      expectedVersion: 0,
      from: ch(r.start + 10),
      to: ch(r.end - 10),
    });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    const r1Rejected = await advance(env, patched.body.rfi, 'REJECTED');
    const r2 = (await revise('conAlpha', r1Rejected)).body.rfi;
    expect(r2.range).toEqual({ start: r.start + 10, end: r.end - 10 });
  });

  describe('editing a revision draft', () => {
    it('may shrink within the parent (200, version+1) but not extend beyond it (400)', async () => {
      const r = env.nextRange();
      const parent = await rfiIn(env, 'REJECTED', { range: r });
      const child = (await revise('conAlpha', parent)).body.rfi;

      const shrink = await env.api.patch('conAlpha', child.id, {
        expectedVersion: 0,
        from: ch(r.start + 20),
        to: ch(r.end - 20),
      });
      expect(shrink.status, JSON.stringify(shrink.body)).toBe(200);
      expect(shrink.body.rfi).toMatchObject({
        version: 1,
        range: { start: r.start + 20, end: r.end - 20 },
      });

      for (const [from, to] of [
        [r.start - 10, r.end],
        [r.start, r.end + 10],
        [r.start + 50, r.end + 50],
      ]) {
        const before = await snapshot(env, child.id);
        const res = await env.api.patch('conAlpha', child.id, {
          expectedVersion: 1,
          from: ch(from),
          to: ch(to),
        });
        const error = expectError(res, 400, 'VALIDATION');
        expect(error.message).toBe(
          `A revision must stay within its parent's range ${r.from} to ${r.to}`,
        );
        expect(await snapshot(env, child.id)).toEqual(before);
      }

      // growing back to the full parent range is fine
      const full = await env.api.patch('conAlpha', child.id, {
        expectedVersion: 1,
        from: r.from,
        to: r.to,
      });
      expect(full.status).toBe(200);
      expect(full.body.rfi.range).toEqual({ start: r.start, end: r.end });
    });

    it('a partial leftover may not cover the approved part of its parent', async () => {
      const r = env.nextRange();
      const { leftovers } = await facts(env, {}, async (q) => {
        const { rfi } = await factsRfiIn(q, {
          packageId: env.pkg['PKG-1'],
          layerId: env.layer.EMBANKMENT,
          startM: r.start,
          endM: r.end,
          createdBy: env.users.conAlpha.id,
          to: 'INSPECTED',
        });
        return partApprove(q, rfi, { startM: r.start, endM: r.start + 60 });
      });
      expect(leftovers).toHaveLength(1);
      const leftover = leftovers[0];
      expect([leftover.start_m, leftover.end_m]).toEqual([r.start + 60, r.end]);

      // inside the parent but over the approved part -> 400
      const before = await snapshot(env, leftover.id);
      const res = await env.api.patch('conAlpha', leftover.id, {
        expectedVersion: 0,
        from: ch(r.start + 50),
        to: r.to,
      });
      const error = expectError(res, 400, 'VALIDATION');
      expect(error.message).toBe(
        `A leftover revision cannot cover the approved part ${ch(r.start + 50)} to ${ch(r.start + 60)}`,
      );
      expect(await snapshot(env, leftover.id)).toEqual(before);

      // shrinking within the leftover is fine
      const ok = await env.api.patch('conAlpha', leftover.id, {
        expectedVersion: 0,
        from: ch(r.start + 70),
        to: r.to,
      });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.rfi.origin).toBe('PARTIAL_LEFTOVER');
    });

    it('a rework revision must stay within the revoked range', async () => {
      const r = env.nextRange();
      const rework = await facts(env, {}, async (q) => {
        const { rfi, segment } = await factsRfiIn(q, {
          packageId: env.pkg['PKG-1'],
          layerId: env.layer.EMBANKMENT,
          startM: r.start,
          endM: r.end,
          createdBy: env.users.conAlpha.id,
          to: 'APPROVED',
        });
        const revocation = await revoke(q, segment, { startM: r.start + 20, endM: r.start + 60 });
        return createRevision(q, rfi, {
          origin: 'REVOCATION_REWORK',
          originRevocationId: revocation.id,
          startM: r.start + 20,
          endM: r.start + 60,
          createdBy: env.users.conAlpha.id,
        });
      });

      const before = await snapshot(env, rework.id);
      const res = await env.api.patch('conAlpha', rework.id, {
        expectedVersion: 0,
        from: ch(r.start + 10),
        to: ch(r.start + 60),
      });
      const error = expectError(res, 400, 'VALIDATION');
      expect(error.message).toBe(
        `A rework revision must stay within the revoked range ${ch(r.start + 20)} to ${ch(r.start + 60)}`,
      );
      expect(await snapshot(env, rework.id)).toEqual(before);

      const ok = await env.api.patch('conAlpha', rework.id, {
        expectedVersion: 0,
        from: ch(r.start + 30),
        to: ch(r.start + 60),
      });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    });
  });

  describe('who may revise', () => {
    it.each(['DRAFT', 'SUBMITTED', 'SCHEDULED', 'INSPECTED', 'APPROVED'])(
      'revise of a %s RFI -> 409 INVALID_TRANSITION',
      async (status) => {
        const rfi = await rfiIn(env, status);
        const before = await snapshot(env, rfi.id);
        expectError(await revise('conAlpha', rfi), 409, 'INVALID_TRANSITION');
        expect(await snapshot(env, rfi.id)).toEqual(before);
      },
    );

    it.each([
      ['eng1', 403, 'FORBIDDEN_ROLE'],
      ['pm', 403, 'FORBIDDEN_ROLE'],
      ['admin', 403, 'FORBIDDEN_ROLE'],
      ['conBeta', 404, 'NOT_FOUND'],
      ['eng3', 404, 'NOT_FOUND'],
    ])('revise by %s -> %i %s', async (who, status, code) => {
      const rfi = await rfiIn(env, 'REJECTED');
      const before = await snapshot(env, rfi.id);
      const res = await revise(who, rfi);
      expectError(res, status, code);
      if (status === 404) expect(res.body).toEqual(NOT_FOUND_BODY);
      expect(await snapshot(env, rfi.id)).toEqual(before);
    });

    it('revise with a stale version -> 409 STALE_RFI; with extra input -> 400', async () => {
      const rfi = await rfiIn(env, 'REJECTED');
      const error = expectError(await revise('conAlpha', rfi, rfi.version - 1), 409, 'STALE_RFI');
      expect(error.details.currentVersion).toBe(rfi.version);
      expect(error.message).toMatch(/^Already rejected by Esha Engineer at \d\d:\d\d:\d\d IST\./);
      const before = await snapshot(env, rfi.id);
      expectError(
        await env.api.act('conAlpha', rfi.id, 'revise', {
          expectedVersion: rfi.version,
          from: '0+000',
          to: '0+050',
        }),
        400,
        'VALIDATION',
      );
      expectError(await env.api.act('conAlpha', rfi.id, 'revise', {}), 400, 'VALIDATION');
      expect(await snapshot(env, rfi.id)).toEqual(before);
    });
  });

  describe('DB11: concurrent revisions of one rejection', () => {
    it.each([1, 2, 3])('round %i: two revise calls at once -> exactly one 201', async () => {
      const rfi = await rfiIn(env, 'REJECTED');
      const results = await Promise.all([revise('conAlpha', rfi), revise('conAlpha', rfi)]);
      expect(
        results.map((r) => r.status).sort(),
        JSON.stringify(results.map((r) => r.body)),
      ).toEqual([201, 409]);
      const loser = results.find((r) => r.status === 409);
      expect(loser.body.error.code).toBe('INVALID_TRANSITION');
      const { rows } = await env.pool.query(
        'SELECT count(*)::int AS n FROM rfi WHERE parent_rfi_id = $1',
        [rfi.id],
      );
      expect(rows[0].n).toBe(1);
    });
  });
});
