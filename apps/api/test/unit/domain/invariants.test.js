import { describe, expect, it } from 'vitest';
import {
  checkFoundation,
  checkInvariants,
  checkRevisionTree,
  checkRevocations,
  checkStack,
} from '../../../src/domain/invariants.js';
import * as domain from '../../../src/domain/index.js';
import { L, T, emptyState, flag, r, rfi, seg } from './variantB.fixtures.js';

// A consistent base: Embankment, Subgrade and GSB approved on [0,1000).
const sound = (over = {}) =>
  emptyState({
    asOf: T(5),
    rfis: [
      rfi('E', L.EMBANKMENT, 'APPROVED', 0, 1000),
      rfi('S', L.SUBGRADE, 'APPROVED', 0, 1000),
      rfi('G', L.GSB, 'APPROVED', 0, 1000),
      ...(over.rfis ?? []),
    ],
    segments: [
      seg('sE', 'E', L.EMBANKMENT, 0, 1000, 0),
      seg('sS', 'S', L.SUBGRADE, 0, 1000, 0),
      seg('sG', 'G', L.GSB, 0, 1000, 0),
      ...(over.segments ?? []),
    ],
    revocations: over.revocations ?? [],
    flags: over.flags ?? [],
  });
const revoked = (id, segmentId, rfiId, layerId, start, end) => ({
  id,
  segmentId,
  rfiId,
  layerId,
  range: r(start, end),
  revokedAt: T(2),
});

describe('a consistent state has no breaches', () => {
  it('passes every invariant', () => {
    expect(checkInvariants(sound({ rfis: [rfi('W', L.WMM, 'SUBMITTED', 0, 500)] }))).toEqual([]);
  });
});

describe('I-Foundation', () => {
  it('breached by live work on uncertified ground without a flag', () => {
    const state = sound({
      rfis: [rfi('W', L.WMM, 'SUBMITTED', 0, 500)],
      revocations: [revoked('V', 'sG', 'G', L.GSB, 100, 300)],
    });
    expect(checkFoundation(state)).toEqual([
      { invariant: 'I-Foundation', rfiId: 'W', layerId: L.WMM, uncovered: [r(100, 300)] },
    ]);
  });

  it('holds once the uncertified part is flagged', () => {
    const state = sound({
      rfis: [rfi('W', L.WMM, 'SUBMITTED', 0, 500)],
      revocations: [revoked('V', 'sG', 'G', L.GSB, 100, 300)],
      flags: [flag('F', 'W', L.WMM, 100, 300, T(2))],
    });
    expect(checkFoundation(state)).toEqual([]);
  });

  it('a resolved flag no longer protects the work', () => {
    const state = sound({
      rfis: [rfi('W', L.WMM, 'SUBMITTED', 0, 500)],
      revocations: [revoked('V', 'sG', 'G', L.GSB, 100, 300)],
      flags: [flag('F', 'W', L.WMM, 100, 300, T(2), T(3))],
    });
    expect(checkFoundation(state)).toHaveLength(1);
  });

  it('a flag resolved exactly at asOf no longer protects the work (as-of boundary)', () => {
    const resolvedAt = (t) =>
      sound({
        rfis: [rfi('W', L.WMM, 'SUBMITTED', 0, 500)],
        revocations: [revoked('V', 'sG', 'G', L.GSB, 100, 300)],
        flags: [flag('F', 'W', L.WMM, 100, 300, T(2), t)],
      });
    expect(checkFoundation(resolvedAt(T(5)))).toHaveLength(1); // asOf = T(5): closed
    expect(checkFoundation(resolvedAt(T(5) + 1))).toEqual([]); // still open at T(5)
  });

  it('drafts and rejected RFIs are not live, so they cannot breach it', () => {
    const state = sound({
      rfis: [rfi('Wd', L.WMM, 'DRAFT', 0, 500), rfi('Wr', L.WMM, 'REJECTED', 0, 500)],
      revocations: [revoked('V', 'sG', 'G', L.GSB, 0, 1000)],
    });
    expect(checkFoundation(state)).toEqual([]);
  });
});

describe('I-Stack', () => {
  it('breached when certified WMM sits on uncertified GSB', () => {
    const state = sound({
      rfis: [rfi('W', L.WMM, 'APPROVED', 0, 500)],
      segments: [seg('sW', 'W', L.WMM, 0, 500, T(1))],
      flags: [flag('Fg', 'G', L.GSB, 200, 300, T(2))],
    });
    expect(checkStack(state)).toEqual([
      { invariant: 'I-Stack', layerId: L.WMM, lowerLayerId: L.GSB, excess: [r(200, 300)] },
    ]);
  });

  it('holds when the WMM over the at-risk GSB is flagged too', () => {
    const state = sound({
      rfis: [rfi('W', L.WMM, 'APPROVED', 0, 500)],
      segments: [seg('sW', 'W', L.WMM, 0, 500, T(1))],
      flags: [flag('Fg', 'G', L.GSB, 200, 300, T(2)), flag('Fw', 'W', L.WMM, 200, 300, T(2))],
    });
    expect(checkStack(state)).toEqual([]);
  });
});

describe('structural invariants', () => {
  it('NO_DOUBLE_REVOCATION: overlapping revocations of one approval', () => {
    const state = sound({
      revocations: [
        revoked('V1', 'sG', 'G', L.GSB, 100, 300),
        revoked('V2', 'sG', 'G', L.GSB, 250, 400),
      ],
    });
    expect(checkRevocations(state)).toEqual([
      {
        invariant: 'NO_DOUBLE_REVOCATION',
        segmentId: 'sG',
        revocationId: 'V2',
        overlap: [r(250, 300)],
      },
    ]);
  });

  it('CHILD_WITHIN_PARENT and SIBLINGS_DISJOINT', () => {
    const child = (id, start, end) =>
      rfi(id, L.GSB, 'DRAFT', start, end, {
        parentId: 'G',
        rootId: 'G',
        revision: 1,
        origin: 'PARTIAL_LEFTOVER',
      });
    const state = sound({
      rfis: [child('C1', 0, 300), child('C2', 200, 400), child('C3', 900, 1100)],
    });
    expect(checkRevisionTree(state).map((b) => [b.invariant, b.rfiId])).toEqual([
      ['SIBLINGS_DISJOINT', 'C2'],
      ['CHILD_WITHIN_PARENT', 'C3'],
    ]);
  });

  it('REWORK_WITHIN_REVOCATION: rework must lie inside its own revocation', () => {
    const rework = (id, start, end, originRevocationId) =>
      rfi(id, L.GSB, 'DRAFT', start, end, {
        parentId: 'G',
        rootId: 'G',
        revision: 1,
        origin: 'REVOCATION_REWORK',
        originRevocationId,
      });
    const state = sound({
      rfis: [
        rework('Rok', 100, 300, 'V'),
        rework('Rbad', 500, 700, 'V2'),
        rework('Rnone', 800, 900, 'ghost'),
      ],
      revocations: [
        revoked('V', 'sG', 'G', L.GSB, 100, 300),
        revoked('V2', 'sG', 'G', L.GSB, 500, 600),
      ],
    });
    expect(checkRevisionTree(state).map((b) => b.rfiId)).toEqual(['Rbad', 'Rnone']);
  });
});

describe('REWORK_WITHIN_REVOCATION without a revocation id', () => {
  it('reports a rework revision that does not name its revocation', () => {
    const state = sound({
      rfis: [
        rfi('Rw', L.GSB, 'DRAFT', 100, 300, {
          parentId: 'G',
          rootId: 'G',
          revision: 1,
          origin: 'REVOCATION_REWORK',
        }),
      ],
    });
    expect(checkRevisionTree(state)).toEqual([
      { invariant: 'REWORK_WITHIN_REVOCATION', rfiId: 'Rw', originRevocationId: null },
    ]);
  });
});

describe('checkInvariants', () => {
  it('collects every breach in a fixed order, frozen', () => {
    const state = sound({
      rfis: [rfi('W', L.WMM, 'APPROVED', 0, 500)],
      segments: [seg('sW', 'W', L.WMM, 0, 500, T(1))],
      revocations: [
        revoked('V1', 'sG', 'G', L.GSB, 100, 300),
        revoked('V2', 'sG', 'G', L.GSB, 200, 400),
      ],
    });
    const breaches = checkInvariants(state);
    expect(breaches.map((b) => b.invariant)).toEqual([
      'I-Foundation',
      'I-Stack',
      'NO_DOUBLE_REVOCATION',
    ]);
    expect(Object.isFrozen(breaches)).toBe(true);
  });

  it('is re-exported from the domain entry point', () => {
    expect(domain.checkInvariants).toBe(checkInvariants);
    expect(domain.checkFoundation).toBe(checkFoundation);
    expect(domain.checkStack).toBe(checkStack);
    expect(domain.checkRevocations).toBe(checkRevocations);
    expect(domain.checkRevisionTree).toBe(checkRevisionTree);
  });
});
