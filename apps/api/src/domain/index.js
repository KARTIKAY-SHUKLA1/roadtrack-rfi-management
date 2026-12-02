// Public surface of the pure domain.

export { DomainError, violation } from './errors.js';
export { assertValidLayerOrder, orderLayers, lowerLayerOf, layersAbove } from './layers.js';
export {
  TRANSITIONS,
  assertTransition,
  allowedActions,
  validateActionPayload,
} from './stateMachine.js';
export { effectiveApproved, openRisk, certified, progress, kmDone } from './coverage.js';
export {
  runRules,
  RULESETS,
  rangeInsidePackage,
  lowerLayerCertified,
  notAtRisk,
  noOverlapOnLayer,
} from './rules/index.js';
export {
  formatRfiNumber,
  nextRevisionNumbers,
  validatePartialApproval,
  splitLeftovers,
  planRevisionChildren,
} from './revisions.js';
export {
  revocationImpact,
  supersededFlags,
  checkClearFlag,
  checkResolveByRevoke,
  flagRevocationRanges,
} from './cascade.js';
export {
  checkFoundation,
  checkStack,
  checkRevocations,
  checkRevisionTree,
  checkInvariants,
} from './invariants.js';
export { STRIP_PRIORITY, paintRanges, paintStrip } from './paint.js';
export { isContractorOf, isAssignedTo, canViewPackage } from './access.js';
export {
  isMonth,
  monthStart,
  nextMonth,
  monthOf,
  plannedCumulativeAt,
  dateReaching,
  daysBehind,
} from './planning.js';
export { stuckStretches, waitingForInspection } from './stuck.js';
