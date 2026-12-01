// STALE_RFI messages (src/rfi/stale.js; ARCHITECTURE §13, BR-13): who changed
// the RFI last, what they did and when, in IST.
import { describe, expect, it } from 'vitest';
import { DISPLAY_TIME_ZONE, formatTime, staleError, staleMessage } from '../../../src/rfi/stale.js';
import { AppError } from '../../../src/lib/errors.js';

describe('formatTime', () => {
  it('uses Asia/Kolkata', () => {
    expect(DISPLAY_TIME_ZONE).toBe('Asia/Kolkata');
  });

  it.each([
    ['2026-12-02T08:32:11.000Z', '14:02:11 IST'],
    ['2026-12-02T08:32:11.999Z', '14:02:11 IST'], // milliseconds are dropped, not rounded
    ['2026-12-01T18:30:00.000Z', '00:00:00 IST'], // IST midnight is 00, never 24
    ['2026-12-01T18:29:59.000Z', '23:59:59 IST'],
    ['2026-06-15T00:00:00.000Z', '05:30:00 IST'], // no daylight saving in India
    ['2026-01-01T06:05:04.000Z', '11:35:04 IST'], // zero padding
  ])('%s -> %s', (iso, expected) => {
    expect(formatTime(new Date(iso))).toBe(expected);
  });
});

describe('staleMessage', () => {
  const at = new Date('2026-12-02T08:32:11Z');

  it.each([
    ['create', 'created'],
    ['edit', 'edited'],
    ['submit', 'submitted'],
    ['schedule', 'scheduled'],
    ['inspect', 'inspected'],
    ['approve', 'approved'],
    ['reject', 'rejected'],
    ['partApprove', 'partly approved'],
    ['revoke', 'revoked'],
    ['revise', 'revised'],
  ])('%s -> "Already %s by ..."', (action, verb) => {
    expect(staleMessage({ action, actorName: 'Eng. Rao', at })).toBe(
      `Already ${verb} by Eng. Rao at 14:02:11 IST. Reload the RFI to see the current state.`,
    );
  });

  it('an unknown action reads "changed"', () => {
    expect(staleMessage({ action: 'auth.login', actorName: 'X', at })).toBe(
      'Already changed by X at 14:02:11 IST. Reload the RFI to see the current state.',
    );
  });

  it.each([null, undefined, ''])('no actor name (%s) leaves out "by"', (actorName) => {
    expect(staleMessage({ action: 'approve', actorName, at })).toBe(
      'Already approved at 14:02:11 IST. Reload the RFI to see the current state.',
    );
  });
});

describe('staleError', () => {
  const rfi = { id: 'r1', version: 4, status: 'APPROVED' };
  const fakeTx = (row) => {
    const calls = [];
    return {
      calls,
      auditLog: {
        findFirst: async (args) => {
          calls.push(args);
          return row;
        },
      },
    };
  };

  it('builds a 409 STALE_RFI from the latest audit row of the RFI', async () => {
    const createdAt = new Date('2026-12-02T08:32:11Z');
    const tx = fakeTx({ action: 'approve', createdAt, actor: { name: 'Esha Engineer' } });
    const err = await staleError(tx, rfi);
    expect(err).toBeInstanceOf(AppError);
    expect(err.status).toBe(409);
    expect(err.code).toBe('STALE_RFI');
    expect(err.message).toBe(
      'Already approved by Esha Engineer at 14:02:11 IST. Reload the RFI to see the current state.',
    );
    expect(err.details).toEqual({
      currentVersion: 4,
      status: 'APPROVED',
      lastChange: { action: 'approve', by: 'Esha Engineer', at: '2026-12-02T08:32:11.000Z' },
    });
    expect(tx.calls[0].where).toEqual({ entityType: 'rfi', entityId: 'r1' });
    expect(tx.calls[0].orderBy).toEqual({ id: 'desc' });
  });

  it('a system change (no actor) has by: null', async () => {
    const createdAt = new Date('2026-12-02T08:32:11Z');
    const err = await staleError(fakeTx({ action: 'revoke', createdAt, actor: null }), rfi);
    expect(err.message).toBe(
      'Already revoked at 14:02:11 IST. Reload the RFI to see the current state.',
    );
    expect(err.details.lastChange.by).toBeNull();
  });

  it('without any audit row: a generic message and no lastChange', async () => {
    const err = await staleError(fakeTx(null), rfi);
    expect(err.message).toBe('This RFI has changed. Reload it to see the current state.');
    expect(err.details).toEqual({ currentVersion: 4, status: 'APPROVED' });
  });
});
