// Fixtures for the M9 screens, shaped like the API responses
// (apps/api/src/rfi/{progress,reports,revocation,flags}.js, routes/audit.js).
import { PROGRESS } from './fakeServer.js';

const KM = {
  EMBANKMENT: [12, 0, 12],
  SUBGRADE: [9.5, 0, 9.5],
  GSB: [6.2, 0, 6.2],
  WMM: [3.4, 0.25, 3.15],
  DBM: [1, 0, 1],
  BC: [0, 0, 0],
};

export const PROGRESS_FULL = {
  ...PROGRESS,
  layers: PROGRESS.layers.map((l) => {
    const [approvedKm, atRiskKm, certifiedKm] = KM[l.layer];
    return {
      ...l,
      approvedKm,
      atRiskKm,
      certifiedKm,
      kmDone: certifiedKm,
      approved: [],
      atRisk: [],
      certified: [],
    };
  }),
};

const months = (planned, actual) =>
  planned.map((p, i) => ({
    month: `2026-${String(10 + i).padStart(2, '0')}`,
    plannedKm: p,
    plannedCumulativeKm: planned.slice(0, i + 1).reduce((a, b) => a + b, 0),
    actualCumulativeKm: actual[i] ?? null,
  }));

export const PVA = {
  packageId: 1,
  asOf: '2026-12-02T08:00:00.000Z',
  currentMonth: '2026-12',
  plan: { id: 7, version: 2 },
  layers: PROGRESS.layers.map((l) => {
    if (l.layer === 'GSB') {
      return {
        layerId: l.layerId,
        layer: l.layer,
        months: months([2, 2, 3], [2, 3.5, 6.2]),
        plannedKmToDate: 6.4,
        actualKm: 6.2,
        daysBehind: 3,
      };
    }
    if (l.layer === 'EMBANKMENT') {
      return {
        layerId: l.layerId,
        layer: l.layer,
        months: months([4, 4, 4], [4, 8, 12]),
        plannedKmToDate: 11,
        actualKm: 12,
        daysBehind: 0,
      };
    }
    return {
      layerId: l.layerId,
      layer: l.layer,
      months: [],
      plannedKmToDate: null,
      actualKm: 0,
      daysBehind: null,
    };
  }),
};

export const STUCK = {
  packageId: 1,
  asOf: '2026-12-02T08:00:00.000Z',
  stuckStretches: [
    {
      layer: 'SUBGRADE',
      nextLayer: 'GSB',
      range: { start: 14000, end: 15000 },
      from: '14+000',
      to: '15+000',
      lengthKm: 1,
      approvedAt: '2026-11-10T06:00:00.000Z',
      daysSinceApproval: 22,
    },
  ],
  waitingForInspection: [
    {
      rfiId: '22222222-2222-4222-8222-222222222222',
      number: 'PKG-1/WMM/0004/R0',
      layer: 'WMM',
      status: 'SUBMITTED',
      from: '11+000',
      to: '11+500',
      submittedAt: '2026-11-28T04:00:00.000Z',
      hoursWaiting: 100.4,
    },
  ],
};

export const PLANS = {
  active: {
    id: 7,
    version: 2,
    isActive: true,
    uploadedAt: '2026-10-01T04:00:00.000Z',
    uploadedBy: { id: 'u-p', name: 'Priya Manager' },
    entries: [{ layer: 'GSB', month: '2026-10', plannedKm: 2 }],
  },
  versions: [
    {
      id: 7,
      version: 2,
      isActive: true,
      uploadedAt: '2026-10-01T04:00:00.000Z',
      uploadedBy: { id: 'u-p', name: 'Priya Manager' },
    },
    {
      id: 3,
      version: 1,
      isActive: false,
      uploadedAt: '2026-09-01T04:00:00.000Z',
      uploadedBy: { id: 'u-p', name: 'Priya Manager' },
    },
  ],
};

const seg = (start, end, status) => ({
  start,
  end,
  from: `${Math.floor(start / 1000)}+${String(start % 1000).padStart(3, '0')}`,
  to: `${Math.floor(end / 1000)}+${String(end % 1000).padStart(3, '0')}`,
  status,
});

export const STRIP = {
  packageId: 1,
  packageCode: 'PKG-1',
  asOf: '2026-12-02T08:00:00.000Z',
  extent: { start: 0, end: 20000, from: '0+000', to: '20+000' },
  rows: PROGRESS.layers.map((l) => ({
    layerId: l.layerId,
    layer: l.layer,
    segments:
      l.layer === 'GSB'
        ? [
            seg(0, 10250, 'APPROVED'),
            seg(10250, 10300, 'REVOKED'),
            seg(10300, 12000, 'APPROVED'),
            seg(12000, 20000, 'NOT_STARTED'),
          ]
        : l.layer === 'WMM'
          ? [
              seg(0, 10300, 'APPROVED'),
              seg(10300, 10400, 'AT_RISK'),
              seg(10400, 20000, 'NOT_STARTED'),
            ]
          : [seg(0, 20000, l.layer === 'EMBANKMENT' ? 'APPROVED' : 'NOT_STARTED')],
  })),
};

export function flag(overrides = {}) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    open: true,
    packageId: 1,
    layer: 'WMM',
    rfi: {
      id: '44444444-4444-4444-8444-444444444444',
      number: 'PKG-1/WMM/0001/R0',
      status: 'APPROVED',
      version: 6,
    },
    range: { start: 10300, end: 10400 },
    chainage: { from: '10+300', to: '10+400' },
    cause: {
      revocationId: 'rev-1',
      layer: 'GSB',
      range: { start: 10250, end: 10400 },
      reason: 'CBR below spec',
      labTestRef: 'LAB-118',
      revokedAt: '2026-12-01T06:00:00.000Z',
    },
    raisedAt: '2026-12-01T06:00:00.000Z',
    resolvedAt: null,
    resolution: null,
    resolutionNote: null,
    resolvedBy: null,
    ...overrides,
  };
}

export const IMPACT = {
  rfi: { id: 'x', number: 'PKG-1/GSB/0002/R0', layer: 'GSB', status: 'APPROVED' },
  range: { start: 10250, end: 10300, from: '10+250', to: '10+300' },
  statusAfter: 'PARTLY_APPROVED',
  fullyRevoked: false,
  rework: {
    number: 'PKG-1/GSB/0002/R1',
    range: { start: 10250, end: 10300 },
    from: '10+250',
    to: '10+300',
  },
  flagsToRaise: [
    {
      rfi: { id: 'w', number: 'PKG-1/WMM/0001/R0', layer: 'WMM', status: 'APPROVED' },
      range: { start: 10250, end: 10300 },
      from: '10+250',
      to: '10+300',
    },
  ],
  flagsToResolve: [],
  affectedDrafts: [
    {
      rfi: { id: 'd', number: 'PKG-1/DBM/0003/R0', layer: 'DBM', status: 'DRAFT' },
      overlap: { start: 10250, end: 10300 },
      from: '10+250',
      to: '10+300',
      message: 'This draft cannot be submitted until WMM is certified again on 10+250 to 10+300',
    },
  ],
  kmImpactByLayer: [
    { layer: 'GSB', certifiedKmBefore: 0.5, certifiedKmAfter: 0.45, deltaKm: -0.05 },
    { layer: 'WMM', certifiedKmBefore: 0.3, certifiedKmAfter: 0.25, deltaKm: -0.05 },
  ],
};

export const auditEntry = (id, overrides = {}) => ({
  id,
  entityType: 'rfi',
  entityId: '11111111-1111-4111-8111-111111111111',
  action: 'approve',
  actor: { id: 'u-e', name: 'Esha Engineer', role: 'ENGINEER' },
  oldValue: { status: 'INSPECTED', version: 3 },
  newValue: { status: 'APPROVED', version: 4 },
  reason: null,
  requestId: `req-${id}`,
  at: '2026-12-02T08:32:11.000Z',
  ...overrides,
});
