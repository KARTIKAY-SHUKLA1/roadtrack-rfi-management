// The rule pipeline (ARCHITECTURE §9): an ordered list of pure functions
// `(context) -> Violation[]`. runRules runs EVERY rule and returns all
// violations together, in rule order, so the user sees every problem at once.
// Adding a rule means adding one function to a list; runRules never changes.
//
// The context carries every fact a rule may need, for ONE package:
//   pkg          the package ({ id, code?, startM, endM, ... })
//   layers       the configured layer order
//   layerId      the layer of the RFI being validated
//   range        the range being validated (requested range, or the part
//                being approved); reported by rangeInsidePackage if invalid
//   rfiId        the RFI being validated, excluded from overlap checks (optional)
//   asOf         epoch milliseconds for coverage calculations
//   segments, revocations, flags   coverage facts of all layers (see coverage.js)
//   rfis         RFIs of the package ({ id, packageId, layerId, status, range })
//
// runRules validates the structure of the context once and THROWS a
// VALIDATION DomainError when it is malformed (a programming error). The
// requested range is the exception: a bad range comes from a user, so it is
// REPORTED as a violation by rangeInsidePackage instead.

import { ERROR_CODES, RFI_STATUS, formatRange, isRange } from '@roadtrack/shared';
import { DomainError } from '../errors.js';
import { lowerLayerOf, orderLayers } from '../layers.js';

const STATUSES = new Set(Object.values(RFI_STATUS));
const isTime = (value) => Number.isSafeInteger(value) && value >= 0;
const isId = (value) => Number.isSafeInteger(value) && value > 0;

function invalid(message) {
  return new DomainError(ERROR_CODES.VALIDATION, `Invalid rule context: ${message}`);
}

function validateContext(ctx) {
  if (ctx === null || typeof ctx !== 'object') throw invalid('a context object is required');
  const { pkg, layerId, asOf, rfiId } = ctx;
  if (pkg === null || typeof pkg !== 'object' || !isId(pkg.id)) {
    throw invalid('pkg needs a positive whole-number id');
  }
  if (!isRange({ start: pkg.startM, end: pkg.endM })) {
    throw invalid('pkg needs valid bounds startM < endM in whole metres');
  }
  // validates the layer order and that layerId is one of its layers
  lowerLayerOf(ctx.layers, layerId);
  if (!isTime(asOf)) throw invalid('asOf must be whole epoch milliseconds (0 or later)');
  if (rfiId !== undefined && rfiId !== null && (typeof rfiId !== 'string' || rfiId === '')) {
    throw invalid('rfiId must be a non-empty text id when given');
  }
  for (const name of ['segments', 'revocations', 'flags', 'rfis']) {
    if (!Array.isArray(ctx[name])) throw invalid(`${name} must be an array (pass [] when empty)`);
  }
  const seen = new Set();
  ctx.rfis.forEach((rfi, i) => {
    const where = `rfis[${i}]`;
    if (rfi === null || typeof rfi !== 'object') throw invalid(`${where} must be an object`);
    if (typeof rfi.id !== 'string' || rfi.id === '') throw invalid(`${where} needs a text id`);
    if (seen.has(rfi.id)) throw invalid(`${where} repeats id "${rfi.id}"`);
    seen.add(rfi.id);
    if (rfi.packageId !== pkg.id) throw invalid(`RFI "${rfi.id}" belongs to another package`);
    if (!isId(rfi.layerId)) throw invalid(`RFI "${rfi.id}" has an invalid layerId`);
    if (!STATUSES.has(rfi.status)) throw invalid(`RFI "${rfi.id}" has an unknown status`);
    if (!isRange(rfi.range)) throw invalid(`RFI "${rfi.id}" has an invalid range`);
  });
}

/**
 * Runs every rule against the context and returns all violations, in rule
 * order. An empty result means the context passed every rule.
 * @param {ReadonlyArray<(ctx: object) => ReadonlyArray<import('../types.js').Violation>>} rules
 * @param {object} ctx see the context description at the top of this file
 * @returns {ReadonlyArray<import('../types.js').Violation>}
 * @throws {DomainError} VALIDATION when the context is malformed
 */
export function runRules(rules, ctx) {
  if (!Array.isArray(rules) || !rules.every((rule) => typeof rule === 'function')) {
    throw new TypeError('rules must be an array of functions');
  }
  validateContext(ctx);
  const violations = [];
  for (const rule of rules) {
    const result = rule(ctx);
    if (!Array.isArray(result)) {
      throw new TypeError(`Rule ${rule.name || '(anonymous)'} must return an array of violations`);
    }
    violations.push(...result);
  }
  return Object.freeze(violations);
}

// ---------- helpers shared by the rules ----------

/** "10+500 to 10+700, 11+200 to 11+300" for a normalized range list. */
export function formatStretches(ranges) {
  return ranges.map(formatRange).join(', ');
}

/** The layer record for an id (the context has already been validated). */
export function layerById(layers, layerId) {
  return orderLayers(layers).find((layer) => layer.id === layerId);
}

/** The coverage facts of the context, in the shape coverage.js expects. */
export function coverageInput(ctx, layerId) {
  const { asOf, segments, revocations, flags } = ctx;
  return { layerId, asOf, segments, revocations, flags };
}
