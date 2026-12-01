// Rule C (BR-31): on one layer, the range may not overlap
//   1. the effective approved coverage of that layer (at-risk approved metres
//      still count: the work physically exists), or
//   2. the range of another OPEN RFI (SUBMITTED, SCHEDULED, INSPECTED).
// Drafts, rejected and revoked RFIs reserve nothing, revoked metres are free
// again, and touching ranges do not overlap (half-open ranges).
// The RFI being validated (ctx.rfiId) is never compared with itself.

import { ERROR_CODES, OPEN_RFI_STATUSES, intersect, isRange, overlaps } from '@roadtrack/shared';
import { effectiveApproved } from '../coverage.js';
import { violation } from '../errors.js';
import { coverageInput, formatStretches, layerById } from './pipeline.js';

/** @param {object} ctx rule context (see pipeline.js) */
export function noOverlapOnLayer(ctx) {
  const { range, layerId, rfiId, rfis, layers } = ctx;
  if (!isRange(range)) return []; // reported by rangeInsidePackage
  const layer = layerById(layers, layerId);
  const found = [];

  const approvedOverlap = intersect([range], effectiveApproved(coverageInput(ctx, layerId)));
  if (approvedOverlap.length) {
    found.push(
      violation(
        ERROR_CODES.OVERLAP,
        `${layer.code} is already approved on ${formatStretches(approvedOverlap)}`,
        { layer: layer.code, approved: approvedOverlap },
      ),
    );
  }

  const conflicts = rfis
    .filter(
      (rfi) =>
        rfi.id !== rfiId &&
        rfi.layerId === layerId &&
        OPEN_RFI_STATUSES.includes(rfi.status) &&
        overlaps(rfi.range, range),
    )
    .sort((a, b) => a.range.start - b.range.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const rfi of conflicts) {
    const overlap = intersect([range], [rfi.range]);
    found.push(
      violation(
        ERROR_CODES.OVERLAP,
        `Overlaps open ${layer.code} RFI ${rfi.id} (${rfi.status}) on ${formatStretches(overlap)}`,
        { layer: layer.code, rfiId: rfi.id, status: rfi.status, overlap },
      ),
    );
  }
  return found;
}
