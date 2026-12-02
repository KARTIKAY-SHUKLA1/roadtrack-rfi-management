// Pure row mappers of the RFI read model and command state
// (src/rfi/views.js toSummary, src/rfi/state.js toDomainRfi / toDomainPackage).
import { describe, expect, it } from 'vitest';
import { toSummary } from '../../../src/rfi/views.js';
import { toDomainPackage, toDomainRfi } from '../../../src/rfi/state.js';

const row = (overrides = {}) => ({
  id: '6f1c1f2e-0000-4000-8000-000000000001',
  packageId: 1,
  layerId: 4,
  serial: 2,
  revision: 0,
  parentRfiId: null,
  rootRfiId: '6f1c1f2e-0000-4000-8000-000000000001',
  origin: 'NEW',
  originRevocationId: null,
  status: 'SUBMITTED',
  startM: 10000,
  endM: 10500,
  version: 3,
  description: 'WMM',
  createdById: 'u1',
  updatedAt: new Date('2026-12-02T08:32:11.123Z'),
  package: { id: 1, code: 'PKG-1', contractorCompanyId: 7 },
  layer: { id: 4, code: 'WMM', name: 'Wet Mix Macadam', sequence: 4 },
  ...overrides,
});

describe('toSummary', () => {
  it('maps a row to the list shape', () => {
    expect(toSummary(row())).toEqual({
      id: '6f1c1f2e-0000-4000-8000-000000000001',
      number: 'PKG-1/WMM/0002',
      packageId: 1,
      packageCode: 'PKG-1',
      layer: { id: 4, code: 'WMM', name: 'Wet Mix Macadam' },
      serial: 2,
      revision: 0,
      parentId: null,
      origin: 'NEW',
      status: 'SUBMITTED',
      range: { start: 10000, end: 10500 },
      chainage: { from: '10+000', to: '10+500' },
      lengthM: 500,
      version: 3,
      updatedAt: '2026-12-02T08:32:11.123Z',
    });
  });

  it.each([
    [1, 'PKG-1/WMM/0002/R1'],
    [12, 'PKG-1/WMM/0002/R12'],
  ])('revision %i is numbered %s', (revision, number) => {
    expect(toSummary(row({ revision })).number).toBe(number);
  });

  it('pads serials to four digits and keeps longer ones', () => {
    expect(toSummary(row({ serial: 1 })).number).toBe('PKG-1/WMM/0001');
    expect(toSummary(row({ serial: 12345 })).number).toBe('PKG-1/WMM/12345');
  });

  it('chainage at the ends of the package', () => {
    const s = toSummary(row({ startM: 0, endM: 20000 }));
    expect(s.chainage).toEqual({ from: '0+000', to: '20+000' });
    expect(s.lengthM).toBe(20000);
  });

  it('a missing updatedAt is null', () => {
    expect(toSummary(row({ updatedAt: null })).updatedAt).toBeNull();
  });

  it('never leaks internal columns (creator id, description, contractor company, layer sequence)', () => {
    const s = toSummary(row());
    expect(s).not.toHaveProperty('createdById');
    expect(s).not.toHaveProperty('description');
    expect(JSON.stringify(s)).not.toContain('contractorCompanyId');
    expect(s.layer).not.toHaveProperty('sequence');
  });
});

describe('toDomainRfi', () => {
  it('maps the columns to the domain names, with the package contractor as company', () => {
    const rfi = toDomainRfi(
      row({ parentRfiId: 'p', rootRfiId: 'root', origin: 'REJECTION_REVISION', revision: 1 }),
      7,
    );
    expect(rfi).toEqual({
      id: '6f1c1f2e-0000-4000-8000-000000000001',
      packageId: 1,
      layerId: 4,
      serial: 2,
      revision: 1,
      parentId: 'p',
      rootId: 'root',
      origin: 'REJECTION_REVISION',
      originRevocationId: null,
      status: 'SUBMITTED',
      range: { start: 10000, end: 10500 },
      companyId: 7,
      version: 3,
    });
  });

  it('is frozen, and so is its range', () => {
    const rfi = toDomainRfi(row(), 7);
    expect(Object.isFrozen(rfi)).toBe(true);
    expect(Object.isFrozen(rfi.range)).toBe(true);
  });

  it('refuses a row with an invalid range', () => {
    expect(() => toDomainRfi(row({ startM: 500, endM: 500 }), 7)).toThrow();
  });
});

describe('toDomainPackage', () => {
  it('keeps only the fields the domain needs, frozen', () => {
    const pkg = toDomainPackage({
      id: 1,
      code: 'PKG-1',
      name: 'Package 1',
      projectId: 3,
      startM: 0,
      endM: 20000,
      contractorCompanyId: 7,
      createdAt: new Date(),
    });
    expect(pkg).toEqual({ id: 1, code: 'PKG-1', startM: 0, endM: 20000, contractorCompanyId: 7 });
    expect(Object.isFrozen(pkg)).toBe(true);
  });
});
