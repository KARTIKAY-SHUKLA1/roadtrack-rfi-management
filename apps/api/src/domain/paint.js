// Strip-view painting (ARCHITECTURE §10 "Strip view", BR-43): chainage
// across, layers down, every metre of the package in exactly one colour.
//
// PRIORITY (highest first) — §10 / BR-43 give
//   "REVOKED/AT_RISK > APPROVED > UNDER_INSPECTION > REJECTED > NOT_STARTED".
// The REVOKED vs AT_RISK tie is resolved as REVOKED > AT_RISK: both §10 and
// BR-43 (and the STRIP_STATUS enum) name REVOKED first, a revocation is final
// (BR-51) while a risk flag is provisional, and showing "at risk" over work
// that was actually revoked would understate the problem.
//
// WHAT EACH COLOUR MEANS on a layer L, as of T:
//   REVOKED           metres revoked by T and NOT approved again (a re-approval
//                     is a new segment that counts in full, BR-51)
//   AT_RISK           metres covered by an open risk flag of L (BR-52)
//   APPROVED          effective approved coverage of L (coverage.js)
//   UNDER_INSPECTION  metres of an open RFI of L (SUBMITTED, SCHEDULED, INSPECTED)
//   REJECTED          metres of a REJECTED RFI of L
//   NOT_STARTED       everything else (drafts reserve nothing, BR-31)
// A metre takes the first colour in PRIORITY that applies to it.
//
// Approvals, revocations and flags are timestamped facts, so those colours
// are exact as of T. RFI statuses are taken as supplied by the caller (the
// statuses valid at T); the domain has no status history.

import {
  ERROR_CODES,
  OPEN_RFI_STATUSES,
  RFI_STATUS,
  STRIP_STATUS,
  intersect,
  isRange,
  normalize,
  subtract,
} from '@roadtrack/shared';
import { effectiveApproved, openRisk } from './coverage.js';
import { indexState } from './cascade.js';
import { DomainError } from './errors.js';

/** Strip colours from highest to lowest priority. NOT_STARTED is the remainder. */
export const STRIP_PRIORITY = Object.freeze([
  STRIP_STATUS.REVOKED,
  STRIP_STATUS.AT_RISK,
  STRIP_STATUS.APPROVED,
  STRIP_STATUS.UNDER_INSPECTION,
  STRIP_STATUS.REJECTED,
  STRIP_STATUS.NOT_STARTED,
]);

const PAINTABLE = new Set(STRIP_PRIORITY.filter((s) => s !== STRIP_STATUS.NOT_STARTED));

function invalid(message) {
  return new DomainError(ERROR_CODES.VALIDATION, message);
}

/** Joins touching segments that have the same status (never different ones). */
function mergeAdjacent(segments) {
  const merged = [];
  for (const seg of segments) {
    const last = merged[merged.length - 1];
    if (last && last.status === seg.status && last.range.end === seg.range.start) {
      merged[merged.length - 1] = {
        status: seg.status,
        range: { start: last.range.start, end: seg.range.end },
      };
    } else {
      merged.push(seg);
    }
  }
  return merged.map(({ range, status }) =>
    Object.freeze({ range: Object.freeze({ start: range.start, end: range.end }), status }),
  );
}

/**
 * Paints `extent` by priority: each metre gets the highest-priority status
 * whose ranges cover it, or NOT_STARTED. Result: chainage-ordered, gap-free,
 * non-overlapping segments covering exactly `extent`, with touching segments
 * of the same status merged.
 * @param {import('./types.js').Range} extent the stretch to paint
 * @param {Partial<Record<string, ReadonlyArray<import('./types.js').Range>>>} rangesByStatus
 *   ranges per paintable status (any may be omitted; NOT_STARTED is implied)
 * @returns {ReadonlyArray<{ range: import('./types.js').Range, status: string }>}
 */
export function paintRanges(extent, rangesByStatus) {
  if (!isRange(extent)) {
    throw new DomainError(ERROR_CODES.INVALID_RANGE, 'The extent to paint is not a valid range');
  }
  if (rangesByStatus === null || typeof rangesByStatus !== 'object') {
    throw invalid('rangesByStatus must be an object of range lists');
  }
  for (const [status, ranges] of Object.entries(rangesByStatus)) {
    if (!PAINTABLE.has(status)) throw invalid(`Cannot paint status ${JSON.stringify(status)}`);
    if (!Array.isArray(ranges) || !ranges.every(isRange)) {
      throw invalid(`The ranges for ${status} must be a list of valid ranges`);
    }
  }

  let remaining = [extent];
  const pieces = [];
  for (const status of STRIP_PRIORITY) {
    const painted =
      status === STRIP_STATUS.NOT_STARTED
        ? remaining
        : intersect(remaining, normalize(rangesByStatus[status] ?? []));
    for (const range of painted) pieces.push({ range, status });
    remaining = subtract(remaining, painted);
  }
  pieces.sort((a, b) => a.range.start - b.range.start);
  return Object.freeze(mergeAdjacent(pieces));
}

/** The ranges that apply to each paintable status on one layer. */
function layerColours(state, layerId) {
  const { asOf, segments, revocations, flags, rfis } = state;
  const approved = effectiveApproved({ layerId, asOf, segments, revocations });
  const revokedEver = revocations
    .filter((v) => v.layerId === layerId && v.revokedAt <= asOf)
    .map((v) => v.range);
  const rfiRanges = (statuses) =>
    rfis.filter((x) => x.layerId === layerId && statuses.includes(x.status)).map((x) => x.range);
  return {
    [STRIP_STATUS.REVOKED]: subtract(revokedEver, approved),
    [STRIP_STATUS.AT_RISK]: openRisk({ layerId, asOf, flags }),
    [STRIP_STATUS.APPROVED]: approved,
    [STRIP_STATUS.UNDER_INSPECTION]: rfiRanges(OPEN_RFI_STATUSES),
    [STRIP_STATUS.REJECTED]: rfiRanges([RFI_STATUS.REJECTED]),
  };
}

/**
 * The strip view of a package as of `asOf`: one row per layer, bottom layer
 * first, each row covering exactly [pkg.startM, pkg.endM).
 * @param {object} state { pkg, layers, asOf, segments, revocations, flags, rfis }
 * @returns {Readonly<{ extent: import('./types.js').Range, asOf: number,
 *   rows: ReadonlyArray<{ layerId: number, layer: string, segments: ReadonlyArray<object> }> }>}
 */
export function paintStrip(state) {
  if (state === null || typeof state !== 'object') throw invalid('A state object is required');
  const { pkg } = state;
  if (pkg === null || typeof pkg !== 'object' || !isRange({ start: pkg.startM, end: pkg.endM })) {
    throw invalid('pkg needs valid bounds startM < endM in whole metres');
  }
  const { ordered } = indexState(state);
  const extent = Object.freeze({ start: pkg.startM, end: pkg.endM });
  return Object.freeze({
    extent,
    asOf: state.asOf,
    rows: Object.freeze(
      ordered.map((layer) =>
        Object.freeze({
          layerId: layer.id,
          layer: layer.code,
          segments: paintRanges(extent, layerColours(state, layer.id)),
        }),
      ),
    ),
  });
}
