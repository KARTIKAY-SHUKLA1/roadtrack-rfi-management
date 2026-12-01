// Public surface of the pure domain. Later M1 steps add the rule pipeline,
// revisions, cascade and strip painting here.

export { DomainError, violation } from './errors.js';
export { assertValidLayerOrder, orderLayers, lowerLayerOf, layersAbove } from './layers.js';
export {
  TRANSITIONS,
  assertTransition,
  allowedActions,
  validateActionPayload,
} from './stateMachine.js';
export { effectiveApproved, openRisk, certified, progress, kmDone } from './coverage.js';
