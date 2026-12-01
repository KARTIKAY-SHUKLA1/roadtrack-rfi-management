// Rule B (BR-30): the layer directly below must be CERTIFIED over the whole
// range. The bottom layer has no prerequisite.
//
// Coverage of the lower layer comes from coverage.js (M1.6):
//   approved  = effective approved coverage (revocations removed)
//   certified = approved - open risk flags
// Every metre of the range that is not certified is either
//   - MISSING: never approved, or revoked      (range - approved)
//   - AT RISK: approved but currently flagged  (range ∩ approved - certified)
// Both are reported, each as a full list of stretches in chainage order.
//
// Runs at submission and again at approval / partial approval, because the
// lower layer can be revoked or flagged in between.

import { ERROR_CODES, intersect, isRange, subtract } from '@roadtrack/shared';
import { certified, effectiveApproved } from '../coverage.js';
import { violation } from '../errors.js';
import { lowerLayerOf } from '../layers.js';
import { coverageInput, formatStretches } from './pipeline.js';

/** @param {object} ctx rule context (see pipeline.js) */
export function lowerLayerCertified(ctx) {
  const { range, layers, layerId } = ctx;
  if (!isRange(range)) return []; // reported by rangeInsidePackage
  const lower = lowerLayerOf(layers, layerId);
  if (lower === null) return []; // bottom layer: no prerequisite

  const input = coverageInput(ctx, lower.id);
  const approved = effectiveApproved(input);
  const notCertified = subtract([range], certified(input));
  if (notCertified.length === 0) return [];

  const missing = subtract(notCertified, approved);
  const atRisk = intersect(notCertified, approved);

  const sentences = [];
  if (missing.length) sentences.push(`${lower.code} not approved on ${formatStretches(missing)}`);
  if (atRisk.length) {
    sentences.push(`${lower.code} approval at risk on ${formatStretches(atRisk)}`);
  }
  return [
    violation(ERROR_CODES.LAYER_NOT_CERTIFIED, sentences.join('. '), {
      layer: lower.code,
      layerId: lower.id,
      missing,
      atRisk,
    }),
  ];
}
