// Domain invariants (ARCHITECTURE §11 "Invariants", plus the structural rules
// the database will also enforce). Each check returns a frozen list of
// breaches; an empty list means the invariant holds. They are used by tests
// now and by the stress run later (M7), and they compute coverage only
// through coverage.js, so there is a single source of truth.
//
//   I-Foundation   every live RFI X on a layer above the bottom:
//                  liveRange(X) - Certified(layer below) ⊆ open flags of X
//   I-Stack        Certified(L) ⊆ Certified(layer below L)
//   NO_DOUBLE_REVOCATION       revocations of one approval never overlap (DB2)
//   CHILD_WITHIN_PARENT        a revision lies inside its parent, same root (DB3, BR-22)
//   SIBLINGS_DISJOINT          children of one parent never overlap (DB10, BR-22)
//   REWORK_WITHIN_REVOCATION   a rework revision lies inside the range of
//                              the revocation it was created for (BR-22)

import { RFI_ORIGIN, intersect, normalize, subtract } from '@roadtrack/shared';
import { certified } from './coverage.js';
import { indexState, isOpenAt, liveRangeOf } from './cascade.js';
import { lowerLayerOf } from './layers.js';

const isUnset = (value) => value === null || value === undefined;

function layerCertified(state, layerId) {
  const { asOf, segments, revocations, flags } = state;
  return certified({ layerId, asOf, segments, revocations, flags });
}

/** I-Foundation: live work not on certified ground is always flagged. */
export function checkFoundation(state) {
  const { ordered, segmentByRfi } = indexState(state);
  const breaches = [];
  for (const rfi of state.rfis) {
    const lower = lowerLayerOf(ordered, rfi.layerId);
    if (!lower) continue;
    const live = liveRangeOf(rfi, state, segmentByRfi);
    if (live.length === 0) continue;
    const flagged = normalize(
      state.flags.filter((f) => f.rfiId === rfi.id && isOpenAt(f, state.asOf)).map((f) => f.range),
    );
    const uncovered = subtract(subtract(live, layerCertified(state, lower.id)), flagged);
    if (uncovered.length) {
      breaches.push(
        Object.freeze({
          invariant: 'I-Foundation',
          rfiId: rfi.id,
          layerId: rfi.layerId,
          uncovered,
        }),
      );
    }
  }
  return Object.freeze(breaches);
}

/** I-Stack: certified coverage never exceeds the certified layer below. */
export function checkStack(state) {
  const { ordered } = indexState(state);
  const breaches = [];
  for (const layer of ordered.slice(1)) {
    const lower = lowerLayerOf(ordered, layer.id);
    const excess = subtract(layerCertified(state, layer.id), layerCertified(state, lower.id));
    if (excess.length) {
      breaches.push(
        Object.freeze({ invariant: 'I-Stack', layerId: layer.id, lowerLayerId: lower.id, excess }),
      );
    }
  }
  return Object.freeze(breaches);
}

/** NO_DOUBLE_REVOCATION: no metre of an approval is revoked twice. */
export function checkRevocations(state) {
  indexState(state);
  const breaches = [];
  const bySegment = new Map();
  for (const revocation of state.revocations) {
    const earlier = bySegment.get(revocation.segmentId) ?? [];
    const overlap = intersect(
      [revocation.range],
      earlier.map((v) => v.range),
    );
    if (overlap.length) {
      breaches.push(
        Object.freeze({
          invariant: 'NO_DOUBLE_REVOCATION',
          segmentId: revocation.segmentId,
          revocationId: revocation.id,
          overlap,
        }),
      );
    }
    bySegment.set(revocation.segmentId, [...earlier, revocation]);
  }
  return Object.freeze(breaches);
}

/** Revision tree: children inside parents, disjoint siblings, rework inside its revocation. */
export function checkRevisionTree(state) {
  const { rfiById } = indexState(state);
  const breaches = [];
  const childrenOf = new Map();

  for (const rfi of state.rfis) {
    if (isUnset(rfi.parentId)) continue;
    const parent = rfiById.get(rfi.parentId);
    const within =
      parent && parent.rootId === rfi.rootId && subtract([rfi.range], [parent.range]).length === 0;
    if (!within) {
      breaches.push(
        Object.freeze({ invariant: 'CHILD_WITHIN_PARENT', rfiId: rfi.id, parentId: rfi.parentId }),
      );
    }
    const siblings = childrenOf.get(rfi.parentId) ?? [];
    const overlap = intersect(
      [rfi.range],
      siblings.map((s) => s.range),
    );
    if (overlap.length) {
      breaches.push(
        Object.freeze({
          invariant: 'SIBLINGS_DISJOINT',
          rfiId: rfi.id,
          parentId: rfi.parentId,
          overlap,
        }),
      );
    }
    childrenOf.set(rfi.parentId, [...siblings, rfi]);

    if (rfi.origin === RFI_ORIGIN.REVOCATION_REWORK) {
      const revocation = state.revocations.find((v) => v.id === rfi.originRevocationId);
      const ok =
        revocation &&
        revocation.rfiId === rfi.parentId &&
        subtract([rfi.range], [revocation.range]).length === 0;
      if (!ok) {
        breaches.push(
          Object.freeze({
            invariant: 'REWORK_WITHIN_REVOCATION',
            rfiId: rfi.id,
            originRevocationId: rfi.originRevocationId ?? null,
          }),
        );
      }
    }
  }
  return Object.freeze(breaches);
}

/**
 * Every invariant, in a fixed order. Empty when the state is consistent.
 * @param {object} state { layers, asOf, segments, revocations, flags, rfis }
 */
export function checkInvariants(state) {
  return Object.freeze([
    ...checkFoundation(state),
    ...checkStack(state),
    ...checkRevocations(state),
    ...checkRevisionTree(state),
  ]);
}
