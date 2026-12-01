// Variant B: revocation impact, the at-risk cascade and risk-flag guards
// (ARCHITECTURE §11, BR-50..56). Pure decisions only: the functions describe
// what must be written; persistence, ids, locking and audit come later.
//
// Terms
//   live RFI    status SUBMITTED, SCHEDULED, INSPECTED, APPROVED or PARTLY_APPROVED
//   live range  open RFI -> its requested range; approved RFI -> its effective
//               approved range (its approval segment minus its own revocations)
//
// Revoking range X of an approved RFI (one contiguous range inside its
// effective approved range):
//   1. records one revocation of the RFI's approval segment (never edits it);
//   2. RFI becomes REVOKED if nothing approved remains, else PARTLY_APPROVED;
//   3. plans a REVOCATION_REWORK draft for X (M1.8 planRevisionChildren);
//   4. flags every live RFI on EVERY layer above with exactly X ∩ live range,
//      one flag per contiguous piece (an approved live range can have holes);
//   5. supersedes the RFI's own open flags that no longer cover live metres.
// Drafts above X get no flag but are listed as affected (U-10).

import {
  ERROR_CODES,
  FLAG_RESOLUTION,
  LIVE_RFI_STATUSES,
  OPEN_RFI_STATUSES,
  REVOCATION_SOURCE,
  RFI_ORIGIN,
  RFI_STATUS,
  contains,
  intersect,
  isRange,
  subtract,
} from '@roadtrack/shared';
import { certified, effectiveApproved, openRisk, progress } from './coverage.js';
import { DomainError, violation } from './errors.js';
import { layersAbove, lowerLayerOf, orderLayers } from './layers.js';
import { planRevisionChildren } from './revisions.js';
import { formatStretches } from './rules/pipeline.js';

const STATUSES = new Set(Object.values(RFI_STATUS));
const isTime = (value) => Number.isSafeInteger(value) && value >= 0;
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isUnset = (value) => value === null || value === undefined;

function invalid(message, details) {
  return new DomainError(ERROR_CODES.VALIDATION, message, details);
}

// ---------------------------------------------------------------------------
// State: every fact of ONE package as of `asOf`
//   { layers, asOf, segments, revocations, flags, rfis }
// ---------------------------------------------------------------------------

/**
 * Validates the structure of a package state and indexes it. Coverage facts
 * are validated in depth by coverage.js whenever they are used.
 */
export function indexState(state) {
  if (state === null || typeof state !== 'object') throw invalid('A state object is required');
  const { layers, asOf } = state;
  const ordered = orderLayers(layers);
  if (!isTime(asOf)) throw invalid('asOf must be whole epoch milliseconds (0 or later)');
  for (const name of ['segments', 'revocations', 'flags', 'rfis']) {
    if (!Array.isArray(state[name])) {
      throw invalid(`${name} must be an array (pass [] when empty)`);
    }
  }
  const layerIds = new Set(ordered.map((l) => l.id));
  const rfiById = new Map();
  state.rfis.forEach((rfi, i) => {
    if (rfi === null || typeof rfi !== 'object' || !isText(rfi.id)) {
      throw invalid(`rfis[${i}] needs a text id`);
    }
    if (rfiById.has(rfi.id)) throw invalid(`RFI id "${rfi.id}" is repeated`);
    if (!layerIds.has(rfi.layerId)) throw invalid(`RFI "${rfi.id}" is on an unknown layer`);
    if (!STATUSES.has(rfi.status)) throw invalid(`RFI "${rfi.id}" has an unknown status`);
    if (!isRange(rfi.range)) throw invalid(`RFI "${rfi.id}" has an invalid range`);
    rfiById.set(rfi.id, rfi);
  });
  const segmentByRfi = new Map();
  state.segments.forEach((segment) => {
    const rfi = rfiById.get(segment?.rfiId);
    if (!rfi) throw invalid(`Approval segment "${segment?.id}" refers to an unknown RFI`);
    if (rfi.layerId !== segment.layerId) {
      throw invalid(`Approval segment "${segment.id}" is on a different layer than its RFI`);
    }
    if (segmentByRfi.has(rfi.id)) throw invalid(`RFI "${rfi.id}" has more than one approval`);
    segmentByRfi.set(rfi.id, segment);
  });
  return { ordered, rfiById, segmentByRfi };
}

/** Coverage input for one layer of the state. */
function layerFacts(state, layerId) {
  const { asOf, segments, revocations, flags } = state;
  return { layerId, asOf, segments, revocations, flags };
}

/**
 * The live range of an RFI as of `asOf` (see terms above); [] when not live.
 * @returns {ReadonlyArray<import('./types.js').Range>}
 */
export function liveRangeOf(rfi, state, segmentByRfi) {
  if (!LIVE_RFI_STATUSES.includes(rfi.status)) return Object.freeze([]);
  if (OPEN_RFI_STATUSES.includes(rfi.status)) return Object.freeze([rfi.range]);
  const segment = segmentByRfi.get(rfi.id);
  if (!segment) throw invalid(`RFI "${rfi.id}" is ${rfi.status} but has no approval segment`);
  return effectiveApproved({
    layerId: segment.layerId,
    asOf: state.asOf,
    segments: [segment],
    revocations: state.revocations.filter((v) => v.segmentId === segment.id),
  });
}

/**
 * A flag is open at T when raised by T and not yet resolved at T; a flag
 * resolved exactly at T is closed (the same as-of rule as coverage.js).
 */
export const isOpenAt = (flag, asOf) =>
  flag.raisedAt <= asOf && (isUnset(flag.resolvedAt) || flag.resolvedAt > asOf);

/**
 * Sorts by layer order (nearest first), then chainage, then RFI id: one
 * deterministic order. `rangeOf` picks the range compared.
 */
function byLayerThenChainage(ordered, rangeOf) {
  const rank = new Map(ordered.map((l, i) => [l.id, i]));
  return (a, b) =>
    rank.get(a.layerId) - rank.get(b.layerId) ||
    rangeOf(a).start - rangeOf(b).start ||
    (a.rfiId < b.rfiId ? -1 : a.rfiId > b.rfiId ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Superseding
// ---------------------------------------------------------------------------

/**
 * Open flags that must be SUPERSEDED (BR-55): the flagged RFI is no longer
 * live (e.g. rejected), or none of the flag's metres are live any more
 * (they fell into a partial-approval leftover or were revoked).
 * @param {object} state package state (see indexState)
 * @returns {ReadonlyArray<string>} flag ids, in input order
 */
export function supersededFlags(state) {
  const { ordered, rfiById, segmentByRfi } = indexState(state);
  openRisk({ layerId: ordered[0].id, asOf: state.asOf, flags: state.flags }); // validates the flags
  return Object.freeze(
    state.flags
      .filter((flag) => isOpenAt(flag, state.asOf))
      .filter((flag) => {
        const rfi = rfiById.get(flag.rfiId);
        if (!rfi) throw invalid(`Risk flag "${flag.id}" refers to an unknown RFI`);
        return intersect([flag.range], liveRangeOf(rfi, state, segmentByRfi)).length === 0;
      })
      .map((flag) => flag.id),
  );
}

// ---------------------------------------------------------------------------
// Revocation impact (the plan behind the impact preview and the revocation)
// ---------------------------------------------------------------------------

function checkRevokedRange(rfi, segment, range, state, layerCode) {
  if (!isRange(range)) {
    throw new DomainError(ERROR_CODES.INVALID_RANGE, 'The revoked range is not a valid range');
  }
  const outside = subtract([range], [segment.range]);
  if (outside.length) {
    throw invalid(
      `The revoked range must lie within the approval of RFI "${rfi.id}"; outside on ${formatStretches(outside)}`,
      { outside },
    );
  }
  const effective = liveOfSegment(segment, state);
  const alreadyRevoked = subtract([range], effective);
  if (alreadyRevoked.length) {
    throw new DomainError(
      ERROR_CODES.ALREADY_REVOKED,
      `${layerCode} already revoked on ${formatStretches(alreadyRevoked)}`,
      { alreadyRevoked },
    );
  }
  return effective;
}

function liveOfSegment(segment, state) {
  return effectiveApproved({
    layerId: segment.layerId,
    asOf: state.asOf,
    segments: [segment],
    revocations: state.revocations.filter((v) => v.segmentId === segment.id),
  });
}

function checkSource(input, rfi, range) {
  const { source = REVOCATION_SOURCE.LAB_TEST, sourceFlagId } = input;
  if (source === REVOCATION_SOURCE.LAB_TEST) {
    if (!isUnset(sourceFlagId)) throw invalid('A lab-test revocation has no sourceFlagId');
    return { source, sourceFlag: null };
  }
  if (source !== REVOCATION_SOURCE.FLAG_RESOLUTION) {
    throw invalid(`Unknown revocation source ${JSON.stringify(source)}`);
  }
  const sourceFlag = input.flags.find((f) => f.id === sourceFlagId);
  if (!sourceFlag) throw invalid('A flag-resolution revocation needs the id of its flag');
  if (sourceFlag.rfiId !== rfi.id) throw invalid('The source flag belongs to another RFI');
  if (!isOpenAt(sourceFlag, input.asOf)) throw invalid('The source flag is not open');
  if (!contains(sourceFlag.range, range)) {
    throw invalid('A flag-resolution revocation must lie within its flag');
  }
  return { source, sourceFlag };
}

/**
 * Plans the revocation of `range` on the approved RFI `rfiId` at `asOf`.
 * The same plan serves the impact preview (nothing written) and, later, the
 * revocation itself (the service writes what the plan describes).
 *
 * @param {object} input package state plus:
 *   rfiId              the approved RFI whose approval is revoked
 *   range              X, one contiguous range inside its effective approval
 *   revocationId       id for the new revocation (assigned by the caller)
 *   maxRevisionInTree  highest revision in the RFI's tree (for the rework)
 *   source             LAB_TEST (default) or FLAG_RESOLUTION
 *   sourceFlagId       the flag being resolved, for FLAG_RESOLUTION
 * @returns {Readonly<{
 *   revocation: object, rfiStatusAfter: string, fullyRevoked: boolean,
 *   rework: object, flagsToRaise: ReadonlyArray<object>,
 *   flagsToResolve: ReadonlyArray<object>, affectedDrafts: ReadonlyArray<object>,
 *   kmImpactByLayer: ReadonlyArray<object>
 * }>}
 * @throws {DomainError} VALIDATION, INVALID_RANGE or ALREADY_REVOKED
 */
export function revocationImpact(input) {
  const { ordered, rfiById, segmentByRfi } = indexState(input);
  const { rfiId, range, revocationId, maxRevisionInTree, asOf } = input;

  const rfi = rfiById.get(rfiId);
  if (!rfi) throw invalid(`Unknown RFI "${rfiId}"`);
  const segment = segmentByRfi.get(rfi.id);
  if (!segment) throw invalid(`RFI "${rfi.id}" has no approval to revoke`);
  if (!isText(revocationId)) throw invalid('revocationId must be non-empty text');
  if (input.revocations.some((v) => v.id === revocationId)) {
    throw invalid(`Revocation id "${revocationId}" is already used`);
  }
  const layer = ordered.find((l) => l.id === rfi.layerId);
  const effectiveBefore = checkRevokedRange(rfi, segment, range, input, layer.code);
  const { source, sourceFlag } = checkSource(input, rfi, range);

  // 1-2. the revocation and the RFI's resulting status
  const revocation = Object.freeze({
    id: revocationId,
    segmentId: segment.id,
    rfiId: rfi.id,
    layerId: rfi.layerId,
    range,
    revokedAt: asOf,
    source,
    sourceFlagId: sourceFlag ? sourceFlag.id : null,
  });
  const remaining = subtract(effectiveBefore, [range]);
  const fullyRevoked = remaining.length === 0;

  // 3. rework draft for exactly X, numbered after the tree maximum
  const [rework] = planRevisionChildren({
    parent: rfi,
    origin: RFI_ORIGIN.REVOCATION_REWORK,
    range,
    originRevocationId: revocationId,
    maxRevisionInTree,
  });

  // 4. flags on every live RFI above, and drafts above for the preview
  const above = new Set(layersAbove(ordered, rfi.layerId).map((l) => l.id));
  const flagsToRaise = [];
  const affectedDrafts = [];
  for (const other of input.rfis) {
    if (!above.has(other.layerId)) continue;
    if (other.status === RFI_STATUS.DRAFT) {
      // X and a draft range are both contiguous: they share at most one range
      const [overlap] = intersect([range], [other.range]);
      if (overlap) {
        const lower = lowerLayerOf(ordered, other.layerId);
        affectedDrafts.push(
          Object.freeze({
            rfiId: other.id,
            layerId: other.layerId,
            overlap,
            message: `Submission will be refused until ${lower.code} is re-certified on ${formatStretches([overlap])}`,
          }),
        );
      }
      continue;
    }
    for (const piece of intersect([range], liveRangeOf(other, input, segmentByRfi))) {
      flagsToRaise.push(
        Object.freeze({
          rfiId: other.id,
          layerId: other.layerId,
          revocationId,
          range: piece,
          raisedAt: asOf,
        }),
      );
    }
  }
  flagsToRaise.sort(byLayerThenChainage(ordered, (f) => f.range));
  affectedDrafts.sort(byLayerThenChainage(ordered, (d) => d.overlap));

  // 5. the RFI's own open flags: the source flag is resolved by this
  // revocation; flags left without live metres are superseded
  const flagsToResolve = input.flags
    .filter((f) => f.rfiId === rfi.id && isOpenAt(f, asOf))
    .filter((f) => f === sourceFlag || intersect([f.range], remaining).length === 0)
    .map((f) =>
      Object.freeze(
        f === sourceFlag
          ? {
              flagId: f.id,
              resolution: FLAG_RESOLUTION.REVOKED,
              resolutionRevocationId: revocationId,
            }
          : { flagId: f.id, resolution: FLAG_RESOLUTION.SUPERSEDED },
      ),
    );

  const kmImpactByLayer = impactOnProgress(input, ordered, rfi.layerId, {
    revocation,
    flagsToRaise,
    flagsToResolve,
  });

  return Object.freeze({
    revocation,
    rfiStatusAfter: fullyRevoked ? RFI_STATUS.REVOKED : RFI_STATUS.PARTLY_APPROVED,
    fullyRevoked,
    rework,
    flagsToRaise: Object.freeze(flagsToRaise),
    flagsToResolve: Object.freeze(flagsToResolve),
    affectedDrafts: Object.freeze(affectedDrafts),
    kmImpactByLayer,
  });
}

/** Certified metres of the revoked layer and every layer above, before and after. */
function impactOnProgress(state, ordered, layerId, plan) {
  const resolved = new Set(plan.flagsToResolve.map((r) => r.flagId));
  const after = {
    ...state,
    revocations: [...state.revocations, plan.revocation],
    flags: [
      ...state.flags.map((f) => (resolved.has(f.id) ? { ...f, resolvedAt: state.asOf } : f)),
      ...plan.flagsToRaise.map((f, i) => ({ ...f, id: `${plan.revocation.id}#${i}` })),
    ],
  };
  const affected = [ordered.find((l) => l.id === layerId), ...layersAbove(ordered, layerId)];
  return Object.freeze(
    affected.map((layer) => {
      const before = progress(layerFacts(state, layer.id)).certifiedM;
      const afterM = progress(layerFacts(after, layer.id)).certifiedM;
      return Object.freeze({
        layerId: layer.id,
        layer: layer.code,
        certifiedMBefore: before,
        certifiedMAfter: afterM,
        deltaM: afterM - before,
      });
    }),
  );
}

// ---------------------------------------------------------------------------
// Ending a flag: CLEARED and REVOKED guards
// ---------------------------------------------------------------------------

function findFlag(state, flagId) {
  const flag = state.flags.find((f) => f.id === flagId);
  if (!flag) throw invalid(`Unknown risk flag "${flagId}"`);
  return flag;
}

/**
 * Checks whether a flag may be CLEARED (BR-53): it is open, an engineer note
 * is given, and the directly lower layer is certified over the whole
 * affected range (flag ∩ live range of the flagged RFI).
 * @param {object} input package state plus { flagId, note }
 * @returns {ReadonlyArray<import('./types.js').Violation>} empty when allowed
 */
export function checkClearFlag(input) {
  const { ordered, rfiById, segmentByRfi } = indexState(input);
  const flag = findFlag(input, input.flagId);
  const found = [];
  if (!isOpenAt(flag, input.asOf)) {
    return Object.freeze([violation(ERROR_CODES.VALIDATION, `Risk flag "${flag.id}" is not open`)]);
  }
  if (!isText(input.note)) {
    found.push(
      violation(ERROR_CODES.VALIDATION, 'An engineer note is required to clear a risk flag'),
    );
  }

  const rfi = rfiById.get(flag.rfiId);
  if (!rfi) throw invalid(`Risk flag "${flag.id}" refers to an unknown RFI`);
  const affected = intersect([flag.range], liveRangeOf(rfi, input, segmentByRfi));
  const lower = lowerLayerOf(ordered, flag.layerId);
  if (lower && affected.length) {
    const facts = layerFacts(input, lower.id);
    const approved = effectiveApproved(facts);
    const notCertified = subtract(affected, certified(facts));
    if (notCertified.length) {
      const missing = subtract(notCertified, approved);
      const atRisk = intersect(notCertified, approved);
      const parts = [];
      if (missing.length) parts.push(`${lower.code} not approved on ${formatStretches(missing)}`);
      if (atRisk.length) parts.push(`${lower.code} approval at risk on ${formatStretches(atRisk)}`);
      found.push(
        violation(ERROR_CODES.CLEAR_GUARD, `Cannot clear: ${parts.join('. ')}`, {
          layer: lower.code,
          affected,
          missing,
          atRisk,
        }),
      );
    }
  }
  return Object.freeze(found);
}

/**
 * Checks whether a flag may be resolved by REVOKE (BR-54): it is open and its
 * RFI is approved (flags on open RFIs end by rejection, partial approval or
 * clearing), and some of its metres are still approved.
 * @param {object} input package state plus { flagId }
 * @returns {ReadonlyArray<import('./types.js').Violation>} empty when allowed
 */
export function checkResolveByRevoke(input) {
  const { rfiById, segmentByRfi } = indexState(input);
  const flag = findFlag(input, input.flagId);
  if (!isOpenAt(flag, input.asOf)) {
    return Object.freeze([violation(ERROR_CODES.VALIDATION, `Risk flag "${flag.id}" is not open`)]);
  }
  const rfi = rfiById.get(flag.rfiId);
  if (!rfi) throw invalid(`Risk flag "${flag.id}" refers to an unknown RFI`);
  if (rfi.status !== RFI_STATUS.APPROVED && rfi.status !== RFI_STATUS.PARTLY_APPROVED) {
    return Object.freeze([
      violation(
        ERROR_CODES.INVALID_TRANSITION,
        `Only approved RFIs can be revoked; RFI "${rfi.id}" is ${rfi.status}`,
      ),
    ]);
  }
  if (intersect([flag.range], liveRangeOf(rfi, input, segmentByRfi)).length === 0) {
    return Object.freeze([
      violation(ERROR_CODES.VALIDATION, `Risk flag "${flag.id}" no longer covers approved work`),
    ]);
  }
  return Object.freeze([]);
}

/**
 * The approved stretches a REVOKE resolution revokes: flag ∩ effective
 * approval of the flagged RFI, in chainage order (usually one range; two when
 * the approval already has a revoked hole inside the flag).
 * @param {object} input package state plus { flagId }
 * @returns {ReadonlyArray<import('./types.js').Range>}
 */
export function flagRevocationRanges(input) {
  const { rfiById, segmentByRfi } = indexState(input);
  const flag = findFlag(input, input.flagId);
  const rfi = rfiById.get(flag.rfiId);
  if (!rfi) throw invalid(`Risk flag "${flag.id}" refers to an unknown RFI`);
  return intersect([flag.range], liveRangeOf(rfi, input, segmentByRfi));
}
