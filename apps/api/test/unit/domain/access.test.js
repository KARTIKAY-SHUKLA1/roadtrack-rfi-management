import { describe, expect, it } from 'vitest';
import { canViewPackage, isAssignedTo, isContractorOf } from '../../../src/domain/access.js';

const PKG = { id: 7, contractorCompanyId: 30 };
const contractor = (companyId) => ({ role: 'CONTRACTOR', companyId, packageIds: [] });
const engineer = (packageIds) => ({ role: 'ENGINEER', packageIds });

describe('isContractorOf', () => {
  it('is true only for a contractor of the package company', () => {
    expect(isContractorOf(contractor(30), PKG)).toBe(true);
    expect(isContractorOf(contractor(31), PKG)).toBe(false);
  });

  it('is false for a contractor without a company and for other roles of the same company', () => {
    expect(isContractorOf({ role: 'CONTRACTOR', packageIds: [] }, PKG)).toBe(false);
    expect(isContractorOf({ role: 'CONTRACTOR', companyId: null, packageIds: [] }, PKG)).toBe(
      false,
    );
    expect(isContractorOf({ role: 'ENGINEER', companyId: 30, packageIds: [] }, PKG)).toBe(false);
  });
});

describe('isAssignedTo', () => {
  it('is true only for an engineer assigned to the package', () => {
    expect(isAssignedTo(engineer([7]), PKG)).toBe(true);
    expect(isAssignedTo(engineer([8]), PKG)).toBe(false);
    expect(isAssignedTo({ role: 'PROJECT_MANAGER', packageIds: [7] }, PKG)).toBe(false);
  });
});

describe('canViewPackage (DEC-29: least privilege)', () => {
  it.each([
    ['contractor of the company', contractor(30), true],
    ['contractor of another company', contractor(31), false],
    ['assigned engineer', engineer([1, 7]), true],
    ['unassigned engineer', engineer([1]), false],
    ['project manager', { role: 'PROJECT_MANAGER', packageIds: [] }, true],
    ['admin', { role: 'ADMIN', packageIds: [] }, true],
  ])('%s -> %s', (_name, actor, expected) => {
    expect(canViewPackage(actor, PKG)).toBe(expected);
  });
});
