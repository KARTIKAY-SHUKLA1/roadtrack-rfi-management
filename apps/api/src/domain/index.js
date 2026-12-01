// Public surface of the pure domain. Strip painting is added in a later M1 step.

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
