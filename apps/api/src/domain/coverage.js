// Certified coverage and progress (ARCHITECTURE §10, §11, §12).
//
// For one layer L of one package at time T (epoch milliseconds):
//
//   Approved(T)  = union over segments with approvedAt <= T of
//                  (segment range - ITS OWN revocations with revokedAt <= T)
//   Risk(T)      = union of flag ranges with raisedAt <= T
//                  and (resolvedAt absent or resolvedAt > T)
//   Certified(T) = Approved(T) - Risk(T)
//   kmDone(T)    = length(Certified(T)) / 1000
//
// Every set is normalized before it is measured, and length is measured only
// at the end, so overlapping or duplicate facts never count a metre twice.
// Progress is NEVER computed as approved km minus revoked km minus flagged km.
//
// A revocation is tied to the approval segment it references. It never
// subtracts from another segment, so a later re-approval (a new segment over
// the same metres) counts in full while the old revocation stays on record.
//
// The functions are pure: the caller supplies every fact and the as-of time
// (no clock, no database). Facts must all belong to ONE package; the layer
// is selected with layerId. Malformed facts are rejected, not guessed at.

import {
  ERROR_CODES,
  intersect,
  isRange,
  normalize,
  subtract,
  totalLength,
} from '@roadtrack/shared';
import { DomainError } from './errors.js';

const isTime = (value) => Number.isSafeInteger(value) && value >= 0;
const isLayerId = (value) => Number.isSafeInteger(value) && value > 0;
const isFactId = (value) => typeof value === 'string' && value !== '';
const isUnset = (value) => value === null || value === undefined;

function invalid(message, details) {
  return new DomainError(ERROR_CODES.VALIDATION, message, details);
}

function checkTimeAndLayer({ layerId, asOf }) {
  if (!isLayerId(layerId)) throw invalid('layerId must be a positive whole number');
  if (!isTime(asOf)) throw invalid('asOf must be whole epoch milliseconds (0 or later)');
}

function checkList(list, name) {
  if (!Array.isArray(list)) throw invalid(`${name} must be an array (pass [] when there are none)`);
}

/** Common checks for one fact: object, id, layer, range, timestamp field. */
function checkFact(fact, kind, index, timeField, seenIds) {
  const where = `${kind} at position ${index}`;
  if (fact === null || typeof fact !== 'object') throw invalid(`${where} must be an object`);
  if (!isFactId(fact.id)) throw invalid(`${where} needs a non-empty text id`);
  if (seenIds.has(fact.id)) throw invalid(`${where} repeats id "${fact.id}"`);
  seenIds.add(fact.id);
  if (!isLayerId(fact.layerId)) throw invalid(`${kind} "${fact.id}" has an invalid layerId`);
  if (!isRange(fact.range)) throw invalid(`${kind} "${fact.id}" has an invalid range`);
  if (!isTime(fact[timeField])) {
    throw invalid(`${kind} "${fact.id}" needs ${timeField} as whole epoch milliseconds`);
  }
}

/** Validates segments and revocations; returns revocations grouped by segment id. */
function checkApprovalFacts(segments, revocations) {
  checkList(segments, 'segments');
  checkList(revocations, 'revocations');

  const segmentById = new Map();
  const segmentIds = new Set();
  segments.forEach((segment, i) => {
    checkFact(segment, 'Approval segment', i, 'approvedAt', segmentIds);
    segmentById.set(segment.id, segment);
  });

  const bySegment = new Map();
  const revocationIds = new Set();
  revocations.forEach((revocation, i) => {
    checkFact(revocation, 'Revocation', i, 'revokedAt', revocationIds);
    const segment = segmentById.get(revocation.segmentId);
    if (!segment) {
      throw invalid(
        `Revocation "${revocation.id}" refers to unknown approval segment "${revocation.segmentId}"`,
      );
    }
    if (revocation.layerId !== segment.layerId) {
      throw invalid(`Revocation "${revocation.id}" is on a different layer than its segment`);
    }
    const { start, end } = revocation.range;
    if (start < segment.range.start || end > segment.range.end) {
      throw invalid(`Revocation "${revocation.id}" lies outside its approval segment`);
    }
    if (!bySegment.has(segment.id)) bySegment.set(segment.id, []);
    bySegment.get(segment.id).push(revocation);
  });
  return bySegment;
}

function checkFlags(flags) {
  checkList(flags, 'flags');
  const ids = new Set();
  flags.forEach((flag, i) => {
    checkFact(flag, 'Risk flag', i, 'raisedAt', ids);
    if (!isUnset(flag.resolvedAt)) {
      if (!isTime(flag.resolvedAt)) {
        throw invalid(`Risk flag "${flag.id}" needs resolvedAt as whole epoch milliseconds`);
      }
      if (flag.resolvedAt < flag.raisedAt) {
        throw invalid(`Risk flag "${flag.id}" is resolved before it was raised`);
      }
    }
  });
}

/**
 * Approved coverage of one layer as of T: each segment approved by T minus
 * its own revocations made by T, all unioned and normalized.
 * @param {{ layerId: number, asOf: number,
 *   segments: ReadonlyArray<import('./types.js').ApprovalSegment>,
 *   revocations: ReadonlyArray<import('./types.js').Revocation> }} input
 * @returns {ReadonlyArray<import('./types.js').Range>} normalized, frozen
 */
export function effectiveApproved({ layerId, asOf, segments, revocations }) {
  checkTimeAndLayer({ layerId, asOf });
  const revocationsBySegment = checkApprovalFacts(segments, revocations);

  const pieces = segments
    .filter((segment) => segment.layerId === layerId && segment.approvedAt <= asOf)
    .flatMap((segment) => {
      const revoked = (revocationsBySegment.get(segment.id) ?? [])
        .filter((revocation) => revocation.revokedAt <= asOf)
        .map((revocation) => revocation.range);
      return subtract([segment.range], revoked);
    });
  return normalize(pieces);
}

/**
 * Risk coverage of one layer as of T: flags raised by T and still open at T
 * (a flag resolved exactly at T is no longer open), unioned and normalized.
 * @param {{ layerId: number, asOf: number,
 *   flags: ReadonlyArray<import('./types.js').RiskFlag> }} input
 * @returns {ReadonlyArray<import('./types.js').Range>} normalized, frozen
 */
export function openRisk({ layerId, asOf, flags }) {
  checkTimeAndLayer({ layerId, asOf });
  checkFlags(flags);
  return normalize(
    flags
      .filter(
        (flag) =>
          flag.layerId === layerId &&
          flag.raisedAt <= asOf &&
          (isUnset(flag.resolvedAt) || flag.resolvedAt > asOf),
      )
      .map((flag) => flag.range),
  );
}

/**
 * Certified coverage = Approved - Risk, for one layer as of T.
 * @param {{ layerId: number, asOf: number, segments: ReadonlyArray<object>,
 *   revocations: ReadonlyArray<object>, flags: ReadonlyArray<object> }} input
 * @returns {ReadonlyArray<import('./types.js').Range>} normalized, frozen
 */
export function certified(input) {
  return subtract(effectiveApproved(input), openRisk(input));
}

/**
 * Progress of one layer as of T, in ranges, metres and kilometres.
 * approved = certified + atRisk, where atRisk are approved metres that are
 * currently flagged (risk on unapproved metres is irrelevant).
 * Kilometres are derived from integer metres only at the end.
 * @param {{ layerId: number, asOf: number, segments: ReadonlyArray<object>,
 *   revocations: ReadonlyArray<object>, flags: ReadonlyArray<object> }} input
 */
export function progress(input) {
  const approved = effectiveApproved(input);
  const risk = openRisk(input);
  const certifiedRanges = subtract(approved, risk);
  const atRisk = intersect(approved, risk);

  const approvedM = totalLength(approved);
  const certifiedM = totalLength(certifiedRanges);
  const atRiskM = totalLength(atRisk);
  return Object.freeze({
    approved,
    atRisk,
    certified: certifiedRanges,
    approvedM,
    atRiskM,
    certifiedM,
    approvedKm: approvedM / 1000,
    atRiskKm: atRiskM / 1000,
    certifiedKm: certifiedM / 1000,
  });
}

/**
 * Kilometres done for one layer as of T: the length of certified coverage.
 * @returns {number}
 */
export function kmDone(input) {
  return totalLength(certified(input)) / 1000;
}
