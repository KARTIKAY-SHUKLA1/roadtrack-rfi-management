// Package scope as a Prisma filter: the SQL counterpart of
// domain/access.js canViewPackage, so lists are scoped in the query itself.
import { ROLES } from '@roadtrack/shared';

/** Prisma filter equivalent to canViewPackage, so lists are scoped in SQL. */
export function scopeFilter(actor) {
  if (actor.role === ROLES.CONTRACTOR) return { contractorCompanyId: actor.companyId ?? -1 };
  if (actor.role === ROLES.ENGINEER) return { id: { in: [...actor.packageIds] } };
  return {}; // project manager, admin: every package
}
