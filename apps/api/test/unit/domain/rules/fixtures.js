// Test data shared by the rule tests (not a test file itself).

export const LAYERS = Object.freeze([
  { id: 1, code: 'EMBANKMENT', sequence: 1 },
  { id: 2, code: 'SUBGRADE', sequence: 2 },
  { id: 3, code: 'GSB', sequence: 3 },
  { id: 4, code: 'WMM', sequence: 4 },
  { id: 5, code: 'DBM', sequence: 5 },
  { id: 6, code: 'BC', sequence: 6 },
]);
export const L = { EMBANKMENT: 1, SUBGRADE: 2, GSB: 3, WMM: 4, DBM: 5, BC: 6 };

export const PKG = Object.freeze({
  id: 1,
  code: 'PKG-1',
  startM: 0,
  endM: 20000,
  contractorCompanyId: 10,
});

export const r = (start, end) => ({ start, end });

export const seg = (id, layerId, start, end, approvedAt = 0) => ({
  id,
  rfiId: `rfi-${id}`,
  layerId,
  range: r(start, end),
  approvedAt,
});

export const rev = (id, segmentId, layerId, start, end, revokedAt = 0) => ({
  id,
  segmentId,
  layerId,
  range: r(start, end),
  revokedAt,
});

export const flag = (id, layerId, start, end, raisedAt = 0, resolvedAt = null) => ({
  id,
  rfiId: `rfi-${id}`,
  revocationId: `rev-${id}`,
  layerId,
  range: r(start, end),
  raisedAt,
  resolvedAt,
});

export const rfi = (id, layerId, status, start, end) => ({
  id,
  packageId: PKG.id,
  layerId,
  status,
  range: r(start, end),
});

/** A complete rule context with empty facts; override what a test needs. */
export const ctx = (over = {}) => ({
  pkg: PKG,
  layers: LAYERS,
  layerId: L.WMM,
  range: r(10000, 10500),
  rfiId: 'current',
  asOf: 1000,
  segments: [],
  revocations: [],
  flags: [],
  rfis: [],
  ...over,
});

export const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};
