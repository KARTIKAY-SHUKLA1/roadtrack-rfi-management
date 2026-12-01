// Progress read model (ARCHITECTURE §10, §12; BR-40, BR-44). km done per
// layer comes only from approval facts: approved coverage minus revoked and
// at-risk metres, combined as unions and measured once (coverage.js). The
// whole package is read in one REPEATABLE READ snapshot (runSnapshotRead),
// so the layers can never disagree with each other.
import { progress } from '../domain/coverage.js';
import { runSnapshotRead } from '../db/transactions.js';
import { loadPackageState } from './state.js';

const metresToKm = (m) => Math.round(m) / 1000;

/**
 * Approved, at-risk and certified km per layer of a package as of `asOf`.
 * @param {object} prisma
 * @param {number} packageId
 * @param {Date} asOf facts with a timestamp at or before asOf count
 * @returns {Promise<object | null>} null when the package does not exist
 */
export async function packageProgress(prisma, packageId, asOf) {
  const state = await runSnapshotRead(prisma, (tx) => loadPackageState(tx, packageId));
  if (state.pkg === null) return null;
  const at = asOf.getTime();
  return {
    pkg: state.pkg,
    asOf: asOf.toISOString(),
    layers: state.layers.map((layer) => {
      const p = progress({
        layerId: layer.id,
        asOf: at,
        segments: state.segments,
        revocations: state.revocations,
        flags: state.flags,
      });
      return {
        layerId: layer.id,
        layer: layer.code,
        name: layer.name,
        approvedKm: metresToKm(p.approvedM),
        atRiskKm: metresToKm(p.atRiskM),
        certifiedKm: metresToKm(p.certifiedM),
        // km done is the certified figure (C3): approved = certified + at risk
        kmDone: metresToKm(p.certifiedM),
        approved: p.approved,
        atRisk: p.atRisk,
        certified: p.certified,
      };
    }),
  };
}
