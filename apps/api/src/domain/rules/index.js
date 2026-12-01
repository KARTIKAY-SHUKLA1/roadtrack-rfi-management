// Rule pipeline entry point (ARCHITECTURE §9).
//
// RULESETS group the rules per operation. The layer rule and the risk rule
// run at submission AND again at approval / partial approval (the lower
// layer can be revoked, and flags raised, in between); the overlap rule runs
// at submission. For approve the context range is the RFI's range; for
// partialApprove it is the part being approved. To add a rule, write one
// `(ctx) -> Violation[]` function and add it to the lists that need it;
// runRules does not change.

import { lowerLayerCertified } from './lowerLayerCertified.js';
import { noOverlapOnLayer } from './noOverlapOnLayer.js';
import { notAtRisk } from './notAtRisk.js';
import { rangeInsidePackage } from './rangeInsidePackage.js';

export { runRules } from './pipeline.js';
export { rangeInsidePackage, lowerLayerCertified, notAtRisk, noOverlapOnLayer };

export const RULESETS = Object.freeze({
  submit: Object.freeze([rangeInsidePackage, lowerLayerCertified, notAtRisk, noOverlapOnLayer]),
  approve: Object.freeze([rangeInsidePackage, lowerLayerCertified, notAtRisk]),
  partialApprove: Object.freeze([rangeInsidePackage, lowerLayerCertified, notAtRisk]),
});
