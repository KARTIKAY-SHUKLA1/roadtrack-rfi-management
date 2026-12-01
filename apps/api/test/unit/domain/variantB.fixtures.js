// Shared test data for the Variant B (cascade and invariants) tests.
// Not a test file itself.

export const LAYERS = Object.freeze([
  { id: 1, code: 'EMBANKMENT', sequence: 1 },
  { id: 2, code: 'SUBGRADE', sequence: 2 },
  { id: 3, code: 'GSB', sequence: 3 },
  { id: 4, code: 'WMM', sequence: 4 },
  { id: 5, code: 'DBM', sequence: 5 },
  { id: 6, code: 'BC', sequence: 6 },
]);
export const L = { EMBANKMENT: 1, SUBGRADE: 2, GSB: 3, WMM: 4, DBM: 5, BC: 6 };

export const r = (start, end) => ({ start, end });
export const T = (n) => n * 1000;

let serial = 0;
/** A root RFI (revision 0). */
export const rfi = (id, layerId, status, start, end, over = {}) => ({
  id,
  packageId: 1,
  layerId,
  serial: over.serial ?? ++serial,
  revision: 0,
  parentId: null,
  rootId: id,
  origin: 'NEW',
  status,
  range: r(start, end),
  companyId: 10,
  version: 1,
  ...over,
});

export const seg = (id, rfiId, layerId, start, end, approvedAt) => ({
  id,
  rfiId,
  layerId,
  range: r(start, end),
  approvedAt,
});

export const flag = (id, rfiId, layerId, start, end, raisedAt, resolvedAt = null) => ({
  id,
  rfiId,
  revocationId: `rev-of-${id}`,
  layerId,
  range: r(start, end),
  raisedAt,
  resolvedAt,
});

export const emptyState = (over = {}) => ({
  layers: LAYERS,
  asOf: 0,
  segments: [],
  revocations: [],
  flags: [],
  rfis: [],
  ...over,
});

/** Highest revision in the tree of an RFI (by rootId). */
export function maxRevisionInTree(state, rfiId) {
  const root = state.rfis.find((x) => x.id === rfiId).rootId;
  return Math.max(...state.rfis.filter((x) => x.rootId === root).map((x) => x.revision));
}

/**
 * Applies a revocation plan the way the service will: write the revocation,
 * update the RFI status, add the rework draft and the new flags (with the
 * given ids), and resolve flags. Returns a new state; nothing is mutated.
 */
export function applyPlan(state, plan, { reworkId, flagIds }) {
  const resolutions = new Map(plan.flagsToResolve.map((x) => [x.flagId, x]));
  return {
    ...state,
    revocations: [...state.revocations, plan.revocation],
    rfis: [
      ...state.rfis.map((x) =>
        x.id === plan.revocation.rfiId ? { ...x, status: plan.rfiStatusAfter } : x,
      ),
      { ...plan.rework, id: reworkId, version: 1 },
    ],
    flags: [
      ...state.flags.map((f) =>
        resolutions.has(f.id)
          ? { ...f, resolvedAt: state.asOf, resolution: resolutions.get(f.id).resolution }
          : f,
      ),
      ...plan.flagsToRaise.map((f, i) => ({ ...f, id: flagIds[i] })),
    ],
  };
}

/** Resolves flags at state.asOf with a resolution. */
export function resolveFlags(state, ids, resolution) {
  return {
    ...state,
    flags: state.flags.map((f) =>
      ids.includes(f.id) ? { ...f, resolvedAt: state.asOf, resolution } : f,
    ),
  };
}

/** Approves an RFI: status APPROVED plus a new approval segment at state.asOf. */
export function approve(state, rfiId, segmentId) {
  const target = state.rfis.find((x) => x.id === rfiId);
  return {
    ...state,
    rfis: state.rfis.map((x) => (x.id === rfiId ? { ...x, status: 'APPROVED' } : x)),
    segments: [
      ...state.segments,
      seg(segmentId, rfiId, target.layerId, target.range.start, target.range.end, state.asOf),
    ],
  };
}

export const setStatus = (state, rfiId, status) => ({
  ...state,
  rfis: state.rfis.map((x) => (x.id === rfiId ? { ...x, status } : x)),
});
