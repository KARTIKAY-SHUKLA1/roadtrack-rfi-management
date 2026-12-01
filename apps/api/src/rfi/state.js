// Loads one package's facts and maps the rows onto the shapes the pure
// domain expects (src/domain/types.js): ids as text, layer ids as integers,
// ranges as { start, end }, timestamps as epoch milliseconds. Commands call
// it inside runPackageCommand, so the state is read under the package lock
// and every rule sees a consistent, current picture.
import { makeRange } from '@roadtrack/shared';

const ms = (date) => (date === null || date === undefined ? null : date.getTime());
const rangeOf = (row) => makeRange(row.startM, row.endM);

/** The domain Rfi for a row (companyId is the package's contractor company). */
export function toDomainRfi(row, contractorCompanyId) {
  return Object.freeze({
    id: row.id,
    packageId: row.packageId,
    layerId: row.layerId,
    serial: row.serial,
    revision: row.revision,
    parentId: row.parentRfiId,
    rootId: row.rootRfiId,
    origin: row.origin,
    originRevocationId: row.originRevocationId,
    status: row.status,
    range: rangeOf(row),
    companyId: contractorCompanyId,
    version: row.version,
  });
}

/** The domain Package (startM/endM bounds, contractor company). */
export function toDomainPackage(row) {
  return Object.freeze({
    id: row.id,
    code: row.code,
    startM: row.startM,
    endM: row.endM,
    contractorCompanyId: row.contractorCompanyId,
  });
}

/**
 * Every fact of one package: { pkg, layers, rfis, segments, revocations,
 * flags, rfiById, rowById }. `pkg` is null when the package does not exist.
 * @param {object} tx Prisma client or transaction client
 * @param {number} packageId
 */
export async function loadPackageState(tx, packageId) {
  const pkgRow = await tx.package.findUnique({ where: { id: packageId } });
  if (pkgRow === null) return { pkg: null };
  const pkg = toDomainPackage(pkgRow);
  const [layerRows, rfiRows, segmentRows, revocationRows, flagRows] = await Promise.all([
    tx.layer.findMany({ orderBy: { sequence: 'asc' } }),
    tx.rfi.findMany({
      where: { packageId },
      orderBy: [{ layerId: 'asc' }, { serial: 'asc' }, { revision: 'asc' }],
    }),
    tx.approvalSegment.findMany({ where: { packageId }, orderBy: { approvedAt: 'asc' } }),
    tx.revocation.findMany({
      where: { packageId },
      include: { segment: { select: { rfiId: true } } },
      orderBy: { revokedAt: 'asc' },
    }),
    tx.riskFlag.findMany({ where: { packageId }, orderBy: { raisedAt: 'asc' } }),
  ]);

  const layers = layerRows.map((l) =>
    Object.freeze({ id: l.id, code: l.code, name: l.name, sequence: l.sequence }),
  );
  const rfis = rfiRows.map((row) => toDomainRfi(row, pkg.contractorCompanyId));
  const segments = segmentRows.map((s) =>
    Object.freeze({
      id: s.id,
      rfiId: s.rfiId,
      layerId: s.layerId,
      range: rangeOf(s),
      approvedAt: ms(s.approvedAt),
    }),
  );
  const revocations = revocationRows.map((v) =>
    Object.freeze({
      id: v.id,
      segmentId: v.approvalSegmentId,
      rfiId: v.segment.rfiId,
      layerId: v.layerId,
      range: rangeOf(v),
      revokedAt: ms(v.revokedAt),
      source: v.source,
      sourceFlagId: v.sourceFlagId,
    }),
  );
  const flags = flagRows.map((f) => {
    const flag = {
      id: f.id,
      rfiId: f.rfiId,
      revocationId: f.revocationId,
      layerId: f.layerId,
      range: rangeOf(f),
      raisedAt: ms(f.raisedAt),
    };
    if (f.resolvedAt !== null) {
      flag.resolvedAt = ms(f.resolvedAt);
      flag.resolution = f.resolution;
    }
    return Object.freeze(flag);
  });

  return {
    pkg,
    layers,
    rfis,
    segments,
    revocations,
    flags,
    rfiById: new Map(rfis.map((r) => [r.id, r])),
    rowById: new Map(rfiRows.map((r) => [r.id, r])),
  };
}
