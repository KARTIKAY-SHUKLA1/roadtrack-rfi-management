// scopeFilter (src/auth/scope.js): the SQL form of canViewPackage. Checked
// against the domain rule over every role and a few packages.
import { describe, expect, it } from 'vitest';
import { scopeFilter } from '../../../src/auth/scope.js';
import { canViewPackage } from '../../../src/domain/access.js';

/** Evaluates the Prisma filter on a package like the database would. */
function matches(filter, pkg) {
  if ('contractorCompanyId' in filter)
    return pkg.contractorCompanyId === filter.contractorCompanyId;
  if ('id' in filter) return filter.id.in.includes(pkg.id);
  return Object.keys(filter).length === 0;
}

const PACKAGES = [
  { id: 1, contractorCompanyId: 10 },
  { id: 2, contractorCompanyId: 20 },
  { id: 3, contractorCompanyId: 10 },
];

const ACTORS = [
  { role: 'CONTRACTOR', companyId: 10, packageIds: [] },
  { role: 'CONTRACTOR', companyId: 20, packageIds: [1] },
  { role: 'CONTRACTOR', companyId: null, packageIds: [] },
  { role: 'CONTRACTOR', packageIds: [] },
  { role: 'ENGINEER', companyId: 99, packageIds: [1, 2] },
  { role: 'ENGINEER', packageIds: [] },
  { role: 'PROJECT_MANAGER', packageIds: [] },
  { role: 'ADMIN', packageIds: [] },
];

describe('scopeFilter', () => {
  it.each(ACTORS)('agrees with canViewPackage for %o', (actor) => {
    for (const pkg of PACKAGES) {
      expect(matches(scopeFilter(actor), pkg)).toBe(canViewPackage(actor, pkg));
    }
  });

  it('a contractor without a company matches no package (never the unfiltered list)', () => {
    expect(scopeFilter({ role: 'CONTRACTOR', companyId: null, packageIds: [] })).toEqual({
      contractorCompanyId: -1,
    });
  });

  it('the engineer filter is a copy, not the actor array', () => {
    const actor = { role: 'ENGINEER', packageIds: [1] };
    const filter = scopeFilter(actor);
    filter.id.in.push(2);
    expect(actor.packageIds).toEqual([1]);
  });
});
