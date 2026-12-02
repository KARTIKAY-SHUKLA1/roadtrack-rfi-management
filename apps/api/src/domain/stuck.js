// Stuck stretches (brief core requirement 6; ARCHITECTURE §10, BR-41, C9).
//
// (a) Metres where layer L is certified, the approval covering them is more
//     than 30 days old, and the next layer L+1 has NOT started there.
//     "Started" = a live L+1 RFI (Submitted, Scheduled, Inspected, Approved,
//     Partly approved) covers the metre; drafts, rejected and revoked RFIs do
//     not count. The top layer has no next layer and is never stuck.
// (b) RFIs waiting for inspection (Submitted or Scheduled) for more than 48
//     hours since submission.

import { RFI_STATUS, intersect, normalize, subtract } from '@roadtrack/shared';
import { certified, effectiveApproved } from './coverage.js';
import { indexState, liveRangeOf } from './cascade.js';

export const STUCK_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
export const WAITING_AFTER_MS = 48 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * @param {object} state { layers, asOf, segments, revocations, flags, rfis } of one package
 * @returns {ReadonlyArray<{ layerId, layer, nextLayerId, nextLayer, range, approvedAt, daysSinceApproval }>}
 *   in layer order, then chainage
 */
export function stuckStretches(state) {
  const { ordered, segmentByRfi } = indexState(state);
  const { asOf, segments, revocations, flags } = state;
  const out = [];
  ordered.slice(0, -1).forEach((layer, i) => {
    const next = ordered[i + 1];
    const cert = certified({ layerId: layer.id, asOf, segments, revocations, flags });
    const started = normalize(
      state.rfis
        .filter((r) => r.layerId === next.id)
        .flatMap((r) => liveRangeOf(r, state, segmentByRfi)),
    );
    const old = segments
      .filter((s) => s.layerId === layer.id && s.approvedAt <= asOf - STUCK_AFTER_MS)
      .sort((a, b) => a.range.start - b.range.start);
    for (const segment of old) {
      const own = effectiveApproved({
        layerId: layer.id,
        asOf,
        segments: [segment],
        revocations: revocations.filter((v) => v.segmentId === segment.id),
      });
      for (const range of subtract(intersect(own, cert), started)) {
        out.push(
          Object.freeze({
            layerId: layer.id,
            layer: layer.code,
            nextLayerId: next.id,
            nextLayer: next.code,
            range,
            approvedAt: segment.approvedAt,
            daysSinceApproval: Math.floor((asOf - segment.approvedAt) / DAY_MS),
          }),
        );
      }
    }
  });
  return Object.freeze(out);
}

/**
 * RFIs waiting for inspection longer than 48 hours.
 * @param {ReadonlyArray<{ id: string, status: string, submittedAt: number|null }>} rfis
 * @param {number} asOf epoch ms
 * @returns {ReadonlyArray<{ rfiId: string, status: string, submittedAt: number, hoursWaiting: number }>}
 *   longest wait first
 */
export function waitingForInspection(rfis, asOf) {
  return Object.freeze(
    rfis
      .filter(
        (r) =>
          (r.status === RFI_STATUS.SUBMITTED || r.status === RFI_STATUS.SCHEDULED) &&
          Number.isSafeInteger(r.submittedAt) &&
          asOf - r.submittedAt > WAITING_AFTER_MS,
      )
      .map((r) =>
        Object.freeze({
          rfiId: r.id,
          status: r.status,
          submittedAt: r.submittedAt,
          hoursWaiting: Math.floor((asOf - r.submittedAt) / HOUR_MS),
        }),
      )
      .sort((a, b) => a.submittedAt - b.submittedAt),
  );
}
