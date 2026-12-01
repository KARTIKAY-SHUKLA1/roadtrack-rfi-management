// Rule D (§7 approve guard, BR-32, BR-52): no part of the range may be
// covered by an open risk flag on the RFI's OWN layer. Open flags block
// submission, approval and partial approval on their metres.
//
// Open risk comes from coverage.js (M1.6), so the as-of semantics are the
// same everywhere: a flag counts when raisedAt <= asOf and it is not yet
// resolved at asOf (a flag resolved exactly at asOf no longer counts).
// Flags on the layer BELOW are handled by lowerLayerCertified.

import { ERROR_CODES, intersect, isRange } from '@roadtrack/shared';
import { openRisk } from '../coverage.js';
import { violation } from '../errors.js';
import { coverageInput, formatStretches, layerById } from './pipeline.js';

/** @param {object} ctx rule context (see pipeline.js) */
export function notAtRisk(ctx) {
  const { range, layerId, layers } = ctx;
  if (!isRange(range)) return []; // reported by rangeInsidePackage

  const atRisk = intersect([range], openRisk(coverageInput(ctx, layerId)));
  if (atRisk.length === 0) return [];

  const layer = layerById(layers, layerId);
  return [
    violation(ERROR_CODES.AT_RISK, `${layer.code} is at risk on ${formatStretches(atRisk)}`, {
      layer: layer.code,
      atRisk,
    }),
  ];
}
