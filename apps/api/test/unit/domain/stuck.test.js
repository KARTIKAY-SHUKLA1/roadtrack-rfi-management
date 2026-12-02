import { describe, expect, it } from 'vitest';
import { stuckStretches, waitingForInspection } from '../../../src/domain/stuck.js';
import { L, LAYERS, flag, r, rfi, seg } from './variantB.fixtures.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = 100 * DAY;
const OLD = NOW - 31 * DAY;
const RECENT = NOW - 10 * DAY;

const state = (over) => ({
  layers: LAYERS,
  asOf: NOW,
  segments: [],
  revocations: [],
  flags: [],
  rfis: [],
  ...over,
});

describe('stuckStretches (BR-41 a)', () => {
  it('reports certified metres approved over 30 days ago where the next layer has not started', () => {
    const s = state({
      rfis: [
        rfi('E1', L.EMBANKMENT, 'APPROVED', 0, 1000),
        rfi('S1', L.SUBGRADE, 'SUBMITTED', 0, 300), // started on [0, 300)
        rfi('S2', L.SUBGRADE, 'DRAFT', 300, 600), // drafts do not count
        rfi('S3', L.SUBGRADE, 'REJECTED', 600, 700), // nor rejected work
      ],
      segments: [seg('sE1', 'E1', L.EMBANKMENT, 0, 1000, OLD)],
    });
    expect(stuckStretches(s)).toEqual([
      {
        layerId: L.EMBANKMENT,
        layer: 'EMBANKMENT',
        nextLayerId: L.SUBGRADE,
        nextLayer: 'SUBGRADE',
        range: r(300, 1000),
        approvedAt: OLD,
        daysSinceApproval: 31,
      },
    ]);
  });

  it('ignores recent approvals and revoked or at-risk metres; approved work above counts as started', () => {
    const s = state({
      rfis: [
        rfi('E1', L.EMBANKMENT, 'PARTLY_APPROVED', 0, 1000),
        rfi('E2', L.EMBANKMENT, 'APPROVED', 1000, 2000),
        rfi('S1', L.SUBGRADE, 'APPROVED', 0, 100),
      ],
      segments: [
        seg('sE1', 'E1', L.EMBANKMENT, 0, 1000, OLD),
        seg('sE2', 'E2', L.EMBANKMENT, 1000, 2000, RECENT),
        seg('sS1', 'S1', L.SUBGRADE, 0, 100, OLD),
      ],
      revocations: [
        {
          id: 'v1',
          segmentId: 'sE1',
          layerId: L.EMBANKMENT,
          range: r(800, 1000),
          revokedAt: RECENT,
        },
      ],
      flags: [flag('f1', 'E1', L.EMBANKMENT, 500, 600, RECENT)],
    });
    expect(stuckStretches(s).map((x) => [x.layer, x.range.start, x.range.end])).toEqual([
      ['EMBANKMENT', 100, 500],
      ['EMBANKMENT', 600, 800],
      ['SUBGRADE', 0, 100], // subgrade approved long ago, GSB not started
    ]);
  });

  it('lists stretches of several old approvals in chainage order, each with its own age', () => {
    const OLDER = NOW - 45 * DAY;
    const s = state({
      rfis: [
        rfi('E2', L.EMBANKMENT, 'APPROVED', 500, 900),
        rfi('E1', L.EMBANKMENT, 'APPROVED', 0, 300),
      ],
      // given out of chainage order on purpose
      segments: [
        seg('sE2', 'E2', L.EMBANKMENT, 500, 900, OLD),
        seg('sE1', 'E1', L.EMBANKMENT, 0, 300, OLDER),
      ],
    });
    expect(stuckStretches(s).map((x) => [x.range.start, x.range.end, x.daysSinceApproval])).toEqual(
      [
        [0, 300, 45],
        [500, 900, 31],
      ],
    );
  });

  it('never reports the top layer', () => {
    const s = state({
      rfis: [rfi('B1', L.BC, 'APPROVED', 0, 100)],
      segments: [seg('sB1', 'B1', L.BC, 0, 100, OLD)],
    });
    expect(stuckStretches(s)).toEqual([]);
  });
});

describe('waitingForInspection (BR-41 b)', () => {
  it('lists SUBMITTED and SCHEDULED RFIs waiting more than 48 hours, longest first', () => {
    const rfis = [
      { id: 'a', status: 'SUBMITTED', submittedAt: NOW - 49 * HOUR },
      { id: 'b', status: 'SCHEDULED', submittedAt: NOW - 72 * HOUR },
      { id: 'c', status: 'SUBMITTED', submittedAt: NOW - 48 * HOUR }, // exactly 48 h: not yet
      { id: 'd', status: 'INSPECTED', submittedAt: NOW - 100 * HOUR }, // already inspected
      { id: 'e', status: 'DRAFT', submittedAt: null },
    ];
    expect(waitingForInspection(rfis, NOW)).toEqual([
      { rfiId: 'b', status: 'SCHEDULED', submittedAt: NOW - 72 * HOUR, hoursWaiting: 72 },
      { rfiId: 'a', status: 'SUBMITTED', submittedAt: NOW - 49 * HOUR, hoursWaiting: 49 },
    ]);
  });
});
