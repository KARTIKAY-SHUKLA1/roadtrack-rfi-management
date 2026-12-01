// Shared helpers for the database-versus-domain cross-check tests
// (crosscheck.*.test.js). Not a test file itself.
//
// loadState reads one package's facts back from PostgreSQL and maps the rows
// onto the shapes the pure domain expects (src/domain/types.js): ids as text,
// layer ids as integers, ranges as { start, end }, timestamps as epoch ms.
// The other helpers write a domain plan through the facts.js fixture
// builder, compare coverage computed by both sides, and probe what the
// database would report without committing.
import { randomUUID } from 'node:crypto';
import { effectiveApproved, openRisk, certified } from '../../../src/domain/coverage.js';
import { checkInvariants } from '../../../src/domain/invariants.js';
import {
  coverage,
  createRevision,
  getRfi,
  invariantBreaches,
  raiseFlag,
  resolveFlag,
  revoke,
  updateRfi,
} from '../support/facts.js';

const ms = (value) => (value === null || value === undefined ? null : value.getTime());
const range = (row) => ({ start: row.start_m, end: row.end_m });

/** Domain ranges -> [[start, end], ...] (the shape facts.js parses PostgreSQL into). */
export const pairs = (ranges) => ranges.map((x) => [x.start, x.end]);

/** Total metres of [[start, end], ...]. */
export const metres = (list) => list.reduce((sum, [s, e]) => sum + (e - s), 0);

/** The layer order as the domain wants it. */
export async function loadLayers(q) {
  const { rows } = await q.query('SELECT id, code, sequence FROM layer ORDER BY sequence');
  return rows.map((l) => ({ id: l.id, code: l.code, sequence: l.sequence }));
}

/**
 * Every fact of one package, mapped to the domain state
 * { layers, asOf, pkg, rfis, segments, revocations, flags }.
 * @param {{ query: Function }} q pool or client (a client sees its own uncommitted writes)
 * @param {number} packageId
 * @param {number} asOf epoch milliseconds
 */
export async function loadState(q, packageId, asOf) {
  const layers = await loadLayers(q);
  const { rows: pkgRows } = await q.query('SELECT * FROM package WHERE id = $1', [packageId]);
  const p = pkgRows[0];
  const { rows: rfiRows } = await q.query(
    `SELECT * FROM rfi WHERE package_id = $1 ORDER BY layer_id, serial, revision`,
    [packageId],
  );
  const { rows: segRows } = await q.query(
    `SELECT * FROM approval_segment WHERE package_id = $1 ORDER BY approved_at, start_m, id`,
    [packageId],
  );
  const { rows: revRows } = await q.query(
    `SELECT v.*, s.rfi_id FROM revocation v JOIN approval_segment s ON s.id = v.approval_segment_id
     WHERE v.package_id = $1 ORDER BY v.revoked_at, v.start_m, v.id`,
    [packageId],
  );
  const { rows: flagRows } = await q.query(
    `SELECT * FROM risk_flag WHERE package_id = $1 ORDER BY raised_at, layer_id, start_m, id`,
    [packageId],
  );
  return {
    layers,
    asOf,
    pkg: { id: p.id, code: p.code, startM: p.start_m, endM: p.end_m },
    rfis: rfiRows.map((x) => ({
      id: x.id,
      packageId: x.package_id,
      layerId: x.layer_id,
      serial: x.serial,
      revision: x.revision,
      parentId: x.parent_rfi_id,
      rootId: x.root_rfi_id,
      origin: x.origin,
      originRevocationId: x.origin_revocation_id,
      status: x.status,
      range: range(x),
      companyId: p.contractor_company_id,
      version: x.version,
    })),
    segments: segRows.map((x) => ({
      id: x.id,
      rfiId: x.rfi_id,
      layerId: x.layer_id,
      range: range(x),
      approvedAt: ms(x.approved_at),
    })),
    revocations: revRows.map((x) => ({
      id: x.id,
      segmentId: x.approval_segment_id,
      rfiId: x.rfi_id,
      layerId: x.layer_id,
      range: range(x),
      revokedAt: ms(x.revoked_at),
      source: x.source,
      sourceFlagId: x.source_flag_id,
    })),
    flags: flagRows.map((x) => ({
      id: x.id,
      rfiId: x.rfi_id,
      revocationId: x.revocation_id,
      layerId: x.layer_id,
      range: range(x),
      raisedAt: ms(x.raised_at),
      resolvedAt: ms(x.resolved_at),
      resolution: x.resolution,
    })),
  };
}

/** Coverage facts of one layer (coverage.js input). */
export const factsOf = (state, layerId, asOf = state.asOf) => ({
  layerId,
  asOf,
  segments: state.segments,
  revocations: state.revocations,
  flags: state.flags,
});

/** Approved, risk and certified ranges of one layer, computed by the domain. */
export function domainCoverage(state, layerId, asOf = state.asOf) {
  const input = factsOf(state, layerId, asOf);
  return {
    approved: pairs(effectiveApproved(input)),
    risk: pairs(openRisk(input)),
    certified: pairs(certified(input)),
  };
}

/** The same three, computed by rt_effective_approved / rt_open_risk / rt_certified. */
export async function dbCoverage(q, packageId, layerId, at = 'infinity') {
  return {
    approved: await coverage(q, 'rt_effective_approved', packageId, layerId, at),
    risk: await coverage(q, 'rt_open_risk', packageId, layerId, at),
    certified: await coverage(q, 'rt_certified', packageId, layerId, at),
  };
}

/** Certified metres of one layer as of `at` (Date), per rt_certified. */
export async function dbCertifiedM(q, packageId, layerId, at) {
  return metres(await coverage(q, 'rt_certified', packageId, layerId, at));
}

/** Highest revision in the tree of an RFI (by rootId), from a loaded state. */
export function maxRevisionInTree(state, rfiId) {
  const root = state.rfis.find((x) => x.id === rfiId).rootId;
  return Math.max(...state.rfis.filter((x) => x.rootId === root).map((x) => x.revision));
}

/**
 * Domain I-Foundation / I-Stack breaches in the row shape of
 * rt_package_invariant_breaches, sorted; other invariants are left out.
 */
export function domainBreachRows(state) {
  return sortBreaches(
    checkInvariants(state)
      .filter((b) => b.invariant === 'I-Foundation' || b.invariant === 'I-Stack')
      .map((b) => ({
        invariant: b.invariant,
        layer_id: b.layerId,
        rfi_id: b.invariant === 'I-Foundation' ? b.rfiId : null,
        stretches: pairs(b.invariant === 'I-Foundation' ? b.uncovered : b.excess),
      })),
  );
}

export function sortBreaches(rows) {
  const key = (b) => `${b.invariant}|${String(b.layer_id).padStart(6, '0')}|${b.rfi_id ?? ''}`;
  return [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** SQLSTATE of a pg error (or undefined). */
export const sqlstate = (err) => err?.code;

/**
 * Runs `fn(client)` exactly like facts.js `command` (locks, context), then
 * reads rt_package_invariant_breaches inside the transaction and ROLLS BACK.
 * Shows what DB19 would see at commit without storing anything.
 */
export async function probeBreaches(pool, { packageId, actorId, at }, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '5s'`);
    await client.query('SELECT pg_advisory_xact_lock_shared(0, 0)');
    await client.query('SELECT pg_advisory_xact_lock(1, $1::int)', [packageId]);
    await client.query(
      `SELECT set_config('roadtrack.actor_id', $1, true),
              set_config('roadtrack.command_at', $2, true)`,
      [actorId, at.toISOString()],
    );
    await fn(client);
    return sortBreaches(await invariantBreaches(client, packageId));
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

/** Every row of one package's history-bearing tables, for "unchanged" checks. */
export async function snapshot(q, packageId) {
  const out = {};
  for (const [table, order] of [
    ['rfi', 'id'],
    ['approval_segment', 'id'],
    ['revocation', 'id'],
    ['risk_flag', 'id'],
    ['rfi_status_history', 'id'],
    ['rfi_counter', 'layer_id'],
  ]) {
    const { rows } = await q.query(
      `SELECT to_jsonb(t)::text AS j FROM ${table} t WHERE package_id = $1 ORDER BY ${order}`,
      [packageId],
    );
    out[table] = rows.map((r) => r.j);
  }
  return out;
}

/**
 * Writes a revocationImpact plan exactly as the M6a service will, in the
 * running command: the revocation (one fact of the plan's segment), the
 * RFI's status, the rework draft (revision as planned), one flag per planned
 * piece, and the planned resolutions. The plan's placeholder revocation id
 * is replaced by the database id.
 * @param {{ createdBy: string, resolveSource?: boolean, operationId?: string }} options
 *   resolveSource false skips the source flag's REVOKED resolution (multi-piece
 *   REVOKE resolutions resolve the flag after the last piece, DEC-12).
 * @returns {Promise<{ revocation: object, rework: object, flags: object[] }>}
 */
export async function writeRevocationPlan(q, plan, options) {
  const { createdBy, resolveSource = true, operationId = randomUUID() } = options;
  const v = plan.revocation;
  const revocation = await revoke(q, v.segmentId, {
    startM: v.range.start,
    endM: v.range.end,
    source: v.source,
    sourceFlagId: v.sourceFlagId ?? undefined,
    reason: v.source === 'FLAG_RESOLUTION' ? 'Flag resolved by revocation' : 'Lab test failed',
    operationId,
    updateStatus: false,
  });
  const target = await getRfi(q, v.rfiId);
  if (target.status !== plan.rfiStatusAfter) {
    await updateRfi(q, target, { status: plan.rfiStatusAfter });
  }
  const rework = await createRevision(q, target, {
    origin: 'REVOCATION_REWORK',
    startM: plan.rework.range.start,
    endM: plan.rework.range.end,
    originRevocationId: revocation.id,
    revision: plan.rework.revision,
    createdBy,
  });
  const flags = [];
  for (const f of plan.flagsToRaise) {
    flags.push(
      await raiseFlag(q, { rfi: f.rfiId, revocation, startM: f.range.start, endM: f.range.end }),
    );
  }
  for (const x of plan.flagsToResolve) {
    if (x.resolution === 'REVOKED') {
      if (resolveSource) {
        await resolveFlag(q, x.flagId, {
          resolution: 'REVOKED',
          revocationId: revocation.id,
          note: 'Approval revoked',
        });
      }
    } else {
      await resolveFlag(q, x.flagId, { resolution: x.resolution, by: null });
    }
  }
  return { revocation, rework, flags };
}

/**
 * The same plan applied to an in-memory domain state (the domain's view of
 * the resulting state), with database-independent placeholder ids.
 */
export function applyPlanInMemory(state, plan, { resolveSource = true, tag = 'mem' } = {}) {
  const resolutions = new Map(
    plan.flagsToResolve
      .filter((x) => resolveSource || x.resolution !== 'REVOKED')
      .map((x) => [x.flagId, x.resolution]),
  );
  return {
    ...state,
    revocations: [...state.revocations, plan.revocation],
    rfis: [
      ...state.rfis.map((x) =>
        x.id === plan.revocation.rfiId ? { ...x, status: plan.rfiStatusAfter } : x,
      ),
      { ...plan.rework, id: `${tag}-rework`, version: 0 },
    ],
    flags: [
      ...state.flags.map((f) =>
        resolutions.has(f.id)
          ? { ...f, resolvedAt: state.asOf, resolution: resolutions.get(f.id) }
          : f,
      ),
      ...plan.flagsToRaise.map((f, i) => ({ ...f, id: `${tag}-flag-${i}` })),
    ],
  };
}
