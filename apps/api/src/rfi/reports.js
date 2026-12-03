// Reporting read models (brief core requirements 4-6; ARCHITECTURE §10,
// §12; DEC-35): strip view, monthly plans, planned vs actual, stuck
// stretches. Every report reads one package in one REPEATABLE READ snapshot
// and computes with the pure domain (paint.js, coverage.js, planning.js,
// stuck.js), so figures always agree with each other and with progress.
import { ERROR_CODES, ROLES, formatChainage } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { paintStrip } from '../domain/paint.js';
import { kmDone } from '../domain/coverage.js';
import { canViewPackage } from '../domain/access.js';
import { formatRfiNumber } from '../domain/revisions.js';
import {
  daysBehind,
  isMonth,
  monthOf,
  monthStart,
  nextMonth,
  plannedCumulativeAt,
} from '../domain/planning.js';
import { stuckStretches, waitingForInspection } from '../domain/stuck.js';
import { runSnapshotRead } from '../db/transactions.js';
import { writeAudit } from '../db/audit.js';
import { loadPackageState } from './state.js';

const notFound = () => new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
const km = (m) => Math.round(m) / 1000;
const chain = (range) => ({ from: formatChainage(range.start), to: formatChainage(range.end) });

/** Package state for a report, scope-checked (404 when missing or out of scope). */
async function readPackage(tx, actor, packageId) {
  const state = await loadPackageState(tx, packageId);
  if (state.pkg === null || !canViewPackage(actor, state.pkg)) throw notFound();
  return state;
}

/**
 * RFI statuses as of `at` from the status history (DEC-07): the last
 * transition at or before `at`. RFIs created after `at` are absent.
 */
async function statusesAsOf(tx, packageId, at) {
  const rows = await tx.$queryRaw`
    SELECT DISTINCT ON (rfi_id) rfi_id::text AS id, to_status::text AS status
    FROM rfi_status_history
    WHERE package_id = ${packageId}::int AND changed_at <= ${at}
    ORDER BY rfi_id, changed_at DESC, id DESC`;
  return new Map(rows.map((r) => [r.id, r.status]));
}

// ---------------------------------------------------------------------------
// strip view
// ---------------------------------------------------------------------------

/**
 * The strip view (chainage across, layers down) as of `asOf`: each row
 * covers the whole package with coloured, gap-free segments (paint.js,
 * DEC-09). Past dates use the RFI statuses of that moment.
 */
export async function stripView(prisma, actor, packageId, asOf) {
  return runSnapshotRead(prisma, async (tx) => {
    const state = await readPackage(tx, actor, packageId);
    const statuses = await statusesAsOf(tx, packageId, asOf);
    const rfis = state.rfis
      .filter((r) => statuses.has(r.id))
      .map((r) => ({ ...r, status: statuses.get(r.id) }));
    // An RFI created after asOf is absent, so its facts (all later than its
    // creation) go too; the domain refuses facts that name an unknown RFI.
    const existed = (fact) => statuses.has(fact.rfiId);
    const strip = paintStrip({
      pkg: state.pkg,
      layers: state.layers,
      asOf: asOf.getTime(),
      segments: state.segments.filter(existed),
      revocations: state.revocations.filter(existed),
      flags: state.flags.filter(existed),
      rfis,
    });
    return {
      packageId: state.pkg.id,
      packageCode: state.pkg.code,
      asOf: asOf.toISOString(),
      extent: { ...strip.extent, ...chain(strip.extent) },
      rows: strip.rows.map((row) => ({
        layerId: row.layerId,
        layer: row.layer,
        segments: row.segments.map((s) => ({
          start: s.range.start,
          end: s.range.end,
          ...chain(s.range),
          status: s.status,
        })),
      })),
    };
  });
}

// ---------------------------------------------------------------------------
// plans
// ---------------------------------------------------------------------------

/**
 * Uploads a new plan version for a package (project manager; BR-42): the
 * previous active plan is deactivated and kept. One transaction; a
 * concurrent upload loses on the one-active-plan constraint (409).
 * @param {{ entries: ReadonlyArray<{ layer: string, month: string, plannedKm: number }> }} input
 */
export async function uploadPlan(prisma, ctx, packageId, { entries }) {
  if (ctx.actor.role !== ROLES.PROJECT_MANAGER) {
    throw new AppError(403, ERROR_CODES.FORBIDDEN_ROLE, 'Only the project manager uploads plans.');
  }
  return prisma.$transaction(async (tx) => {
    const pkg = await tx.package.findUnique({ where: { id: packageId } });
    if (pkg === null || !canViewPackage(ctx.actor, pkg)) throw notFound();
    const layers = await tx.layer.findMany();
    const layerByCode = new Map(layers.map((l) => [l.code, l]));
    const issues = [];
    const seen = new Set();
    const rows = entries.map((e, i) => {
      const layer = layerByCode.get(e.layer);
      if (!layer) issues.push({ path: `entries.${i}.layer`, message: `Unknown layer ${e.layer}` });
      const key = `${e.layer}|${e.month}`;
      if (seen.has(key)) {
        issues.push({ path: `entries.${i}`, message: `${e.layer} ${e.month} appears twice` });
      }
      seen.add(key);
      return { layerId: layer?.id, month: e.month, plannedM: Math.round(e.plannedKm * 1000) };
    });
    if (issues.length > 0) {
      throw new AppError(400, ERROR_CODES.VALIDATION, 'The plan is not valid.', { issues });
    }
    const latest = await tx.plan.findFirst({
      where: { packageId },
      orderBy: { version: 'desc' },
    });
    await tx.plan.updateMany({ where: { packageId, isActive: true }, data: { isActive: false } });
    const plan = await tx.plan.create({
      data: {
        packageId,
        version: (latest?.version ?? 0) + 1,
        uploadedById: ctx.actor.id,
        uploadedAt: ctx.now,
        isActive: true,
      },
    });
    await tx.planEntry.createMany({
      data: rows.map((r) => ({
        planId: plan.id,
        layerId: r.layerId,
        month: new Date(`${r.month}-01T00:00:00Z`),
        plannedM: r.plannedM,
      })),
    });
    await writeAudit(tx, {
      entityType: 'plan',
      entityId: plan.id,
      action: 'upload',
      actor: ctx.actor,
      oldValue: latest ? { activeVersion: latest.isActive ? latest.version : null } : null,
      newValue: { packageId, version: plan.version, entries: entries.length },
      requestId: ctx.requestId,
      at: ctx.now,
    });
    return plan.id;
  });
}

const monthKey = (date) => date.toISOString().slice(0, 7);

/** The active plan (with entries) and all versions of a package. */
export async function plansOf(prisma, actor, packageId) {
  const pkg = await prisma.package.findUnique({ where: { id: packageId } });
  if (pkg === null || !canViewPackage(actor, pkg)) throw notFound();
  const plans = await prisma.plan.findMany({
    where: { packageId },
    orderBy: { version: 'desc' },
    include: {
      uploadedBy: { select: { id: true, name: true } },
      entries: { include: { layer: { select: { code: true, sequence: true } } } },
    },
  });
  const view = (p) => ({
    id: p.id,
    version: p.version,
    isActive: p.isActive,
    uploadedAt: p.uploadedAt.toISOString(),
    uploadedBy: p.uploadedBy,
  });
  const active = plans.find((p) => p.isActive) ?? null;
  return {
    active: active && {
      ...view(active),
      entries: active.entries
        .map((e) => ({
          layer: e.layer.code,
          sequence: e.layer.sequence,
          month: monthKey(e.month),
          plannedKm: km(e.plannedM),
        }))
        .sort((a, b) => a.sequence - b.sequence || (a.month < b.month ? -1 : 1))
        .map(({ sequence: _s, ...e }) => e),
    },
    versions: plans.map(view),
  };
}

// ---------------------------------------------------------------------------
// planned vs actual
// ---------------------------------------------------------------------------

/**
 * Per layer: planned and actual cumulative km at each plan month end, the
 * figures today, and days behind (BR-42). Actual = certified km (kmDone)
 * as of each month end, never later than `asOf`.
 */
export async function plannedVsActual(prisma, actor, packageId, asOf) {
  return runSnapshotRead(prisma, async (tx) => {
    const state = await readPackage(tx, actor, packageId);
    const plan = await tx.plan.findFirst({
      where: { packageId, isActive: true },
      include: { entries: true },
    });
    const now = asOf.getTime();
    const facts = { segments: state.segments, revocations: state.revocations, flags: state.flags };
    const entriesOf = (layerId) =>
      (plan?.entries ?? [])
        .filter((e) => e.layerId === layerId)
        .map((e) => ({ month: monthKey(e.month), plannedM: e.plannedM }));

    const layers = state.layers.map((layer) => {
      const entries = entriesOf(layer.id);
      const actualM = Math.round(kmDone({ layerId: layer.id, asOf: now, ...facts }) * 1000);
      const months = [];
      if (entries.length > 0) {
        const sorted = entries.map((e) => e.month).sort();
        for (let m = sorted[0]; m <= sorted.at(-1); m = nextMonth(m)) {
          const end = monthStart(nextMonth(m));
          const reached = end <= now ? end : now >= monthStart(m) ? now : null;
          months.push({
            month: m,
            plannedKm: km(entries.find((e) => e.month === m)?.plannedM ?? 0),
            plannedCumulativeKm: km(plannedCumulativeAt(entries, end)),
            actualCumulativeKm:
              reached === null ? null : kmDone({ layerId: layer.id, asOf: reached, ...facts }),
          });
        }
      }
      return {
        layerId: layer.id,
        layer: layer.code,
        months,
        plannedKmToDate: entries.length ? km(plannedCumulativeAt(entries, now)) : null,
        actualKm: km(actualM),
        daysBehind: daysBehind(entries, actualM, now),
      };
    });
    return {
      packageId: state.pkg.id,
      asOf: asOf.toISOString(),
      currentMonth: monthOf(now),
      plan: plan && { id: plan.id, version: plan.version },
      layers,
    };
  });
}

// ---------------------------------------------------------------------------
// stuck stretches
// ---------------------------------------------------------------------------

/** Stuck stretches (BR-41 a) and RFIs waiting over 48 h for inspection (b). */
export async function stuckReport(prisma, actor, packageId, asOf) {
  return runSnapshotRead(prisma, async (tx) => {
    const state = await readPackage(tx, actor, packageId);
    const now = asOf.getTime();
    const stretches = stuckStretches({
      layers: state.layers,
      asOf: now,
      segments: state.segments,
      revocations: state.revocations,
      flags: state.flags,
      rfis: state.rfis,
    });
    const rows = [...state.rowById.values()];
    const waiting = waitingForInspection(
      rows.map((r) => ({
        id: r.id,
        status: r.status,
        submittedAt: r.submittedAt ? r.submittedAt.getTime() : null,
      })),
      now,
    );
    const layerCode = new Map(state.layers.map((l) => [l.id, l.code]));
    return {
      packageId: state.pkg.id,
      asOf: asOf.toISOString(),
      stuckStretches: stretches.map((s) => ({
        layer: s.layer,
        nextLayer: s.nextLayer,
        range: s.range,
        ...chain(s.range),
        lengthKm: km(s.range.end - s.range.start),
        approvedAt: new Date(s.approvedAt).toISOString(),
        daysSinceApproval: s.daysSinceApproval,
      })),
      waitingForInspection: waiting.map((w) => {
        const row = state.rowById.get(w.rfiId);
        return {
          rfiId: w.rfiId,
          number: formatRfiNumber({
            packageCode: state.pkg.code,
            layerCode: layerCode.get(row.layerId),
            serial: row.serial,
            revision: row.revision,
          }),
          layer: layerCode.get(row.layerId),
          status: w.status,
          ...chain({ start: row.startM, end: row.endM }),
          submittedAt: new Date(w.submittedAt).toISOString(),
          hoursWaiting: w.hoursWaiting,
        };
      }),
    };
  });
}

export { isMonth };
