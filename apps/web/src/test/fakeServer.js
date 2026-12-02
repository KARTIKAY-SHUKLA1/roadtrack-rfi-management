// A tiny fake API for component tests: global fetch is replaced by a router
// over "METHOD /path" keys. Each handler returns [status, body] or a body
// (status 200). Every request is recorded with its parsed JSON body.
import { vi } from 'vitest';

export const reply = (status, body) => [status, body];
export const apiError = (status, code, message, details) =>
  reply(status, { error: { code, message, details } });

const DEFAULTS = {
  'GET /api/v1/health': () => ({ status: 'ok', db: 'ok', version: '0.1.0' }),
  'GET /api/v1/auth/csrf': () => ({ csrfToken: 'csrf-anon' }),
  'GET /api/v1/auth/me': () => apiError(401, 'UNAUTHENTICATED', 'Sign in first.'),
  'POST /api/v1/auth/logout': () => ({ csrfToken: 'csrf-anon-2' }),
};

/**
 * @param {Record<string, (req: {url: string, path: string, query: URLSearchParams, body: any}) => any>} handlers
 */
export function fakeServer(handlers = {}) {
  const routes = { ...DEFAULTS, ...handlers };
  const requests = [];
  const fetch = vi.fn(async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const parsed = new URL(url, 'http://localhost');
    const body = init.body ? JSON.parse(init.body) : undefined;
    const req = { method, url, path: parsed.pathname, query: parsed.searchParams, body, init };
    requests.push(req);
    const handler = routes[`${method} ${parsed.pathname}`];
    if (!handler) throw new Error(`fakeServer: no handler for ${method} ${parsed.pathname}`);
    const result = await handler(req);
    const [status, payload] = Array.isArray(result) ? result : [200, result];
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => payload,
    };
  });
  vi.stubGlobal('fetch', fetch);
  return {
    fetch,
    requests,
    /** Requests matching "METHOD /path" (path without the query). */
    calls: (key) => requests.filter((r) => `${r.method} ${r.path}` === key),
    set(key, handler) {
      routes[key] = handler;
    },
  };
}

export const signedInAs = (user) => ({ 'GET /api/v1/auth/me': () => ({ user }) });

export const USERS = {
  contractor: {
    id: 'u-c',
    email: 'contractor@roadtrack.local',
    name: 'Chetan Contractor',
    role: 'CONTRACTOR',
    companyId: 1,
    packageIds: [1],
  },
  engineer: {
    id: 'u-e',
    email: 'engineer1@roadtrack.local',
    name: 'Esha Engineer',
    role: 'ENGINEER',
    companyId: 2,
    packageIds: [1],
  },
  pm: {
    id: 'u-p',
    email: 'pm@roadtrack.local',
    name: 'Priya Manager',
    role: 'PROJECT_MANAGER',
    companyId: 3,
    packageIds: [],
  },
  admin: {
    id: 'u-a',
    email: 'admin@roadtrack.local',
    name: 'Asha Admin',
    role: 'ADMIN',
    companyId: null,
    packageIds: [],
  },
};

export const PACKAGES = [
  {
    id: 1,
    code: 'PKG-1',
    name: 'Package 1',
    startM: 0,
    endM: 20000,
    project: { id: 1, code: 'NH-48', name: 'NH-48' },
    contractorCompany: { id: 1, name: 'Rodic Builders' },
  },
];

export const PROGRESS = {
  packageId: 1,
  packageCode: 'PKG-1',
  asOf: '2026-12-02T08:00:00.000Z',
  layers: [
    ['EMBANKMENT', 'Embankment'],
    ['SUBGRADE', 'Subgrade'],
    ['GSB', 'GSB'],
    ['WMM', 'WMM'],
    ['DBM', 'DBM'],
    ['BC', 'BC'],
  ].map(([code, name], i) => ({ layerId: i + 1, layer: code, name })),
};

export const REFERENCE = {
  'GET /api/v1/packages': () => ({ packages: PACKAGES }),
  'GET /api/v1/packages/1/progress': () => PROGRESS,
  'GET /api/v1/layers': () => ({
    layers: PROGRESS.layers.map((l, i) => ({
      id: l.layerId,
      code: l.layer,
      name: l.name,
      sequence: i + 1,
    })),
  }),
  // M9: the nav badge (open risk flags) and the RFI history (audit trail)
  'GET /api/v1/risk-flags': () => ({ flags: [] }),
  'GET /api/v1/audit': () => ({ entries: [], nextBefore: null }),
};

/** An RFI detail as the API returns it. */
export function rfiDetail(overrides = {}) {
  const base = {
    id: '11111111-1111-4111-8111-111111111111',
    number: 'PKG-1/GSB/0002/R0',
    packageId: 1,
    packageCode: 'PKG-1',
    layer: { id: 3, code: 'GSB', name: 'GSB' },
    serial: 2,
    revision: 0,
    origin: 'NEW',
    status: 'INSPECTED',
    range: { start: 10000, end: 10500 },
    chainage: { from: '10+000', to: '10+500' },
    lengthM: 500,
    version: 4,
    updatedAt: '2026-12-02T08:32:11.000Z',
    description: 'GSB laid and compacted',
    parentId: null,
    rootId: '11111111-1111-4111-8111-111111111111',
    originRevocationId: null,
    createdBy: { id: 'u-c', name: 'Chetan Contractor' },
    createdAt: '2026-12-01T04:00:00.000Z',
    submittedAt: '2026-12-01T05:00:00.000Z',
    scheduledFor: '2026-12-02T05:00:00.000Z',
    scheduledBy: { id: 'u-e', name: 'Esha Engineer' },
    inspectedAt: '2026-12-02T06:00:00.000Z',
    inspectedBy: { id: 'u-e', name: 'Esha Engineer' },
    inspectionNotes: 'Density OK',
    decidedAt: null,
    decidedBy: null,
    decisionReason: null,
    approval: null,
    timeline: [
      { fromStatus: null, toStatus: 'DRAFT', at: '2026-12-01T04:00:00.000Z', by: null },
      {
        fromStatus: 'DRAFT',
        toStatus: 'SUBMITTED',
        at: '2026-12-01T05:00:00.000Z',
        by: { id: 'u-c', name: 'Chetan Contractor' },
      },
    ],
    flags: [],
    allowedActions: ['approve', 'reject', 'partApprove'],
  };
  const rfi = { ...base, ...overrides };
  if (!overrides.revisions) {
    rfi.revisions = [
      {
        id: rfi.id,
        number: rfi.number,
        packageId: 1,
        packageCode: 'PKG-1',
        layer: rfi.layer,
        serial: 2,
        revision: 0,
        origin: rfi.origin,
        status: rfi.status,
        range: rfi.range,
        chainage: rfi.chainage,
        lengthM: rfi.lengthM,
        version: rfi.version,
        updatedAt: rfi.updatedAt,
      },
    ];
  }
  return rfi;
}
