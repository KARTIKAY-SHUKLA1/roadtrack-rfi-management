// Package scope (ARCHITECTURE §7, §15, BR-61). The two scope rules every
// authorisation decision is built from, plus who may VIEW a package.
//
//   contractor of a package   the actor's company is the package's contractor company
//   engineer on a package     the package is in the actor's assigned packageIds
//
// The state machine uses the same two rules for ACTING on an RFI. Viewing
// (DEC-29) is least privilege: contractors see their company's packages,
// engineers their assigned packages, project managers and admins see all.
// Anything out of scope is reported as "not found" by the API (404, BR-61).

import { ROLES } from '@roadtrack/shared';

/** The actor's company holds the package's contract. */
export function isContractorOf(actor, pkg) {
  return (
    actor.role === ROLES.CONTRACTOR &&
    actor.companyId !== undefined &&
    actor.companyId !== null &&
    actor.companyId === pkg.contractorCompanyId
  );
}

/** The actor is an engineer assigned to the package. */
export function isAssignedTo(actor, pkg) {
  return actor.role === ROLES.ENGINEER && actor.packageIds.includes(pkg.id);
}

/**
 * True when the actor may see the package and its data.
 * @param {{ role: string, companyId?: number|null, packageIds: ReadonlyArray<number> }} actor
 * @param {{ id: number, contractorCompanyId: number }} pkg
 */
export function canViewPackage(actor, pkg) {
  if (actor.role === ROLES.PROJECT_MANAGER || actor.role === ROLES.ADMIN) return true;
  return isContractorOf(actor, pkg) || isAssignedTo(actor, pkg);
}
