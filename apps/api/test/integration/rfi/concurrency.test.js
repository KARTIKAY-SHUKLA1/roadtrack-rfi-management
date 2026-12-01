// Concurrency over the API (ARCHITECTURE §13, BR-13; panel step 4): two
// engineers approving the same INSPECTED RFI at the same moment get exactly
// one success and one 409 STALE_RFI that names the first engineer, the
// action and the time; serial numbers are allocated without gaps or
// duplicates under concurrent creates.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL } from '../support/db.js';
import { auditRows, ch, createDraft, istTime, rfiIn, setupRfiEnv } from './support.js';

describe.skipIf(!TEST_URL)('RFI concurrency', () => {
  let env;

  beforeAll(async () => {
    env = await setupRfiEnv();
  });

  afterAll(async () => {
    await env?.close();
  });

  describe('panel step 4: two engineers approve the same RFI at once', () => {
    it.each([1, 2, 3, 4, 5])('round %i: one 200, one 409 STALE_RFI naming the winner', async () => {
      const rfi = await rfiIn(env, 'INSPECTED');
      const results = await Promise.all(
        ['eng1', 'eng2'].map(async (who) => ({
          who,
          res: await env.api.act(who, rfi.id, 'approve', { expectedVersion: rfi.version }),
        })),
      );
      const statuses = results.map((r) => r.res.status).sort();
      expect(statuses, JSON.stringify(results.map((r) => r.res.body))).toEqual([200, 409]);

      const winner = results.find((r) => r.res.status === 200);
      const loser = results.find((r) => r.res.status === 409);
      const winnerUser = env.users[winner.who];
      expect(winner.res.body.rfi.decidedBy.id).toBe(winnerUser.id);

      const error = loser.res.body.error;
      expect(error.code).toBe('STALE_RFI');
      const decidedAt = winner.res.body.rfi.decidedAt;
      expect(error.message).toBe(
        `Already approved by ${winnerUser.name} at ${istTime(decidedAt)} IST. Reload the RFI to see the current state.`,
      );
      expect(error.details).toEqual({
        currentVersion: rfi.version + 1,
        status: 'APPROVED',
        lastChange: { action: 'approve', by: winnerUser.name, at: decidedAt },
      });

      // the database: approved once
      const { rows } = await env.pool.query(
        'SELECT r.version, r.status, r.decided_by, (SELECT count(*)::int FROM approval_segment s WHERE s.rfi_id = r.id) AS segments FROM rfi r WHERE r.id = $1',
        [rfi.id],
      );
      expect(rows[0]).toEqual({
        version: rfi.version + 1,
        status: 'APPROVED',
        decided_by: winnerUser.id,
        segments: 1,
      });
      const audit = await auditRows(env, rfi.id);
      expect(audit.filter((a) => a.action === 'approve')).toHaveLength(1);
      const { rows: history } = await env.pool.query(
        "SELECT count(*)::int AS n FROM rfi_status_history WHERE rfi_id = $1 AND to_status = 'APPROVED'",
        [rfi.id],
      );
      expect(history[0].n).toBe(1);
    });

    it('approve racing reject: exactly one decision; the loser learns what happened', async () => {
      const rfi = await rfiIn(env, 'INSPECTED');
      const [a, b] = await Promise.all([
        env.api.act('eng1', rfi.id, 'approve', { expectedVersion: rfi.version }),
        env.api.act('eng2', rfi.id, 'reject', { expectedVersion: rfi.version, reason: 'Fail' }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const loser = a.status === 409 ? a : b;
      expect(loser.body.error.code).toBe('STALE_RFI');
      expect(loser.body.error.message).toMatch(
        a.status === 200
          ? /^Already approved by Esha Engineer at \d\d:\d\d:\d\d IST\./
          : /^Already rejected by Ravi Engineer at \d\d:\d\d:\d\d IST\./,
      );
      const { rows } = await env.pool.query('SELECT version, status FROM rfi WHERE id = $1', [
        rfi.id,
      ]);
      expect(rows[0].version).toBe(rfi.version + 1);
      expect(['APPROVED', 'REJECTED']).toContain(rows[0].status);
    });

    it('two contractors submitting the same draft: one 200, one STALE_RFI "Already submitted"', async () => {
      const draft = await createDraft(env);
      // the same contractor account in two tabs
      const { signedIn } = await import('../auth/support.js');
      const tab2 = await signedIn(env.app, 'contractor.alpha@roadtrack.local');
      const [a, b] = await Promise.all([
        env.api.act('conAlpha', draft.id, 'submit', { expectedVersion: 0 }),
        env.api.act(tab2, draft.id, 'submit', { expectedVersion: 0 }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const loser = a.status === 409 ? a : b;
      expect(loser.body.error.message).toMatch(/^Already submitted by Arjun Contractor at /);
    });

    it('overlapping submits on the same layer race: exactly one is accepted (no write skew)', async () => {
      const r = env.nextRange();
      const a = await createDraft(env, { range: r });
      const b = await createDraft(env, { range: { from: ch(r.start + 50), to: ch(r.end + 50) } });
      const [ra, rb] = await Promise.all([
        env.api.act('conAlpha', a.id, 'submit', { expectedVersion: 0 }),
        env.api.act('conAlpha', b.id, 'submit', { expectedVersion: 0 }),
      ]);
      expect([ra.status, rb.status].sort()).toEqual([200, 409]);
      expect((ra.status === 409 ? ra : rb).body.error.code).toBe('OVERLAP');
    });
  });

  describe('serial allocation', () => {
    async function maxSerial(layer) {
      const { rows } = await env.pool.query(
        'SELECT coalesce(max(serial), 0)::int AS m FROM rfi WHERE package_id = $1 AND layer_id = $2',
        [env.pkg['PKG-1'], env.layer[layer]],
      );
      return rows[0].m;
    }

    it('concurrent creates on one (package, layer) get distinct consecutive serials', async () => {
      const base = await maxSerial('DBM');
      const N = 4;
      const ranges = Array.from({ length: N }, () => env.nextRange());
      const results = await Promise.all(
        ranges.map((r) =>
          env.api.create('conAlpha', {
            packageId: env.pkg['PKG-1'],
            layerId: env.layer.DBM,
            from: r.from,
            to: r.to,
          }),
        ),
      );
      for (const res of results) expect(res.status, JSON.stringify(res.body)).toBe(201);
      const serials = results.map((res) => res.body.rfi.serial).sort((x, y) => x - y);
      expect(serials).toEqual(Array.from({ length: N }, (_, i) => base + i + 1));
      for (const res of results) {
        expect(res.body.rfi.number).toBe(
          `PKG-1/DBM/${String(res.body.rfi.serial).padStart(4, '0')}`,
        );
      }
    });

    it('each (package, layer) has its own counter', async () => {
      const bcBase = await maxSerial('BC');
      const dbmBase = await maxSerial('DBM');
      const bc = await createDraft(env, { layer: 'BC' });
      expect(bc.serial).toBe(bcBase + 1);
      const dbm = await createDraft(env, { layer: 'DBM' });
      expect(dbm.serial).toBe(dbmBase + 1);
      const { rows } = await env.pool.query(
        'SELECT coalesce(max(serial), 0)::int AS m FROM rfi WHERE package_id = $1 AND layer_id = $2',
        [env.pkg['PKG-2'], env.layer.BC],
      );
      const otherPackage = await createDraft(env, { pkg: 'PKG-2', layer: 'BC' });
      expect(otherPackage.serial).toBe(rows[0].m + 1);
      expect(otherPackage.number).toBe(`PKG-2/BC/${String(rows[0].m + 1).padStart(4, '0')}`);
    });

    it('the first RFI of a fresh (package, layer) is 0001; refused creates do not use a serial', async () => {
      const base = await maxSerial('WMM');
      const bad = await env.api.create('conAlpha', {
        packageId: env.pkg['PKG-1'],
        layerId: env.layer.WMM,
        from: '19+900',
        to: '20+100',
      });
      expect(bad.status).toBe(422);
      const next = await createDraft(env, { layer: 'WMM' });
      expect(next.serial).toBe(base + 1);
      if (base === 0) expect(next.number).toBe('PKG-1/WMM/0001');
    });
  });
});
