// Fixture builder for database integration tests (raw `pg`, no Prisma).
//
// It writes rows exactly as the M4-M6 commands will: inside one transaction
// per command, holding the config and package advisory locks, with the
// command context (roadtrack.actor_id / command_at / request_id) set, so the
// integrity triggers of migration 2 see legitimate writes. Each helper
// performs one step of the RFI workflow with every column that step needs.
//
//   const db = await createTestDatabase();
//   const ref = await seedReference(db.pool);          // once per database
//   const pkg = await createPackage(db.pool, ref);     // fresh package per test
//   const { rfi } = await command(db.pool, { packageId: pkg, actorId: ref.users.engineer.id },
//     (q) => approvedRfi(q, { packageId: pkg, layerId: ref.layers.EMBANKMENT.id, startM: 0, endM: 500 }));
//
// Conventions:
// * `q` is the pg client of the running command (the callback argument).
// * Ranges are half-open integer metres: startM < endM.
// * Every timestamp defaults to the command clock and every actor column to
//   the command actor (read back from the session settings), so a helper
//   called inside `command(...)` needs neither. Pass `at` / `by` to override.
// * Helpers return the written rows as pg returns them (snake_case columns;
//   timestamptz as Date, int4range as text). Pass a row or an id where an
//   RFI, segment, revocation or flag is expected.
// * Database errors are rethrown untouched, so tests assert `err.code`
//   (SQLSTATE) and, for 23xxx errors, `err.constraint`.
import { randomBytes, randomUUID } from 'node:crypto';

/** Bottom-to-top layer order (ARCHITECTURE §1). */
export const LAYERS = Object.freeze([
  { code: 'EMBANKMENT', name: 'Embankment', sequence: 1 },
  { code: 'SUBGRADE', name: 'Subgrade', sequence: 2 },
  { code: 'GSB', name: 'Granular Sub-Base', sequence: 3 },
  { code: 'WMM', name: 'Wet Mix Macadam', sequence: 4 },
  { code: 'DBM', name: 'Dense Bituminous Macadam', sequence: 5 },
  { code: 'BC', name: 'Bituminous Concrete', sequence: 6 },
]);

/** Placeholder bcrypt-shaped hash; these users never log in. */
const DEV_HASH = '$2b$10$fixturefixturefixturefixturefixturefixturefixturefixt';

// ---------------------------------------------------------------- clock

const EPOCH = Date.UTC(2026, 0, 1);
let ticks = 0;

/** A fixed instant `minutes` after 2026-01-01T00:00Z. */
export const minutesAfterEpoch = (minutes) => new Date(EPOCH + minutes * 60_000);

/**
 * The next instant of this test file's monotonic clock (one second apart).
 * `command` uses it when no `at` is given, so successive commands never go
 * back in time (status history must not, DB17).
 */
export function nextInstant() {
  ticks += 1;
  return new Date(EPOCH + 86_400_000 + ticks * 1000);
}

const iso = (value) => (value instanceof Date ? value.toISOString() : String(value));

// The command clock and actor, read back inside SQL. COALESCE($n, CMD_AT)
// lets a helper default to the context while still accepting an override.
const CMD_AT = `nullif(current_setting('roadtrack.command_at', true), '')::timestamptz`;
const CMD_ACTOR = `nullif(current_setting('roadtrack.actor_id', true), '')::uuid`;

const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;
const idOf = (rowOrId) => (rowOrId !== null && typeof rowOrId === 'object' ? rowOrId.id : rowOrId);
const tsParam = (value) => (value === undefined || value === null ? null : iso(value));

// ---------------------------------------------------------------- commands

/**
 * Runs `fn(client)` as one package command, like runPackageCommand:
 * BEGIN; lock_timeout 5s; config lock (0,0) shared; package lock (1,pkg)
 * exclusive; the three roadtrack.* settings; fn; COMMIT. Any error,
 * including one raised by a deferred trigger at COMMIT, rolls back and is
 * rethrown as the original pg error.
 *
 * @param {import('pg').Pool} pool
 * @param {{ packageId: number, actorId?: string, at?: Date|string, requestId?: string,
 *   role?: string, lock?: boolean, context?: boolean }} options `role` runs the
 *   command as that role (SET LOCAL ROLE, e.g. 'roadtrack_app'); `lock: false`
 *   skips the advisory locks and `context: false` the settings (to prove
 *   RT001 / RT008).
 * @param {(client: import('pg').PoolClient) => Promise<any>} fn
 */
export async function command(pool, options, fn) {
  const { packageId, actorId, requestId, role, lock = true, context = true } = options;
  const at = options.at ?? nextInstant();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (role) await client.query(`SET LOCAL ROLE ${quoteIdent(role)}`);
    await client.query(`SET LOCAL lock_timeout = '5s'`);
    if (lock) {
      await client.query('SELECT pg_advisory_xact_lock_shared(0, 0)');
      await client.query('SELECT pg_advisory_xact_lock(1, $1::int)', [packageId]);
    }
    if (context) {
      await client.query(
        `SELECT set_config('roadtrack.actor_id', $1, true),
                set_config('roadtrack.command_at', $2, true),
                set_config('roadtrack.request_id', $3, true)`,
        [actorId ?? '', iso(at), requestId ?? ''],
      );
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs `fn(client)` in a plain transaction (no locks, no context), rolling
 * back afterwards unless `commit` is true. For reference data and for
 * proving refusals of writes made outside a command.
 */
export async function transaction(pool, fn, { commit = true } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query(commit ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------- reference data

/**
 * Creates the reference data of one test database: companies, users, a
 * project, the six layers and one package with two assigned engineers.
 * Call once per database (layers are global and freeze once RFIs exist).
 *
 * @returns {Promise<{
 *   companies: { contractor: object, otherContractor: object, client: object },
 *   users: { contractor: object, otherContractor: object, engineer: object, engineer2: object,
 *     outsider: object, pm: object, admin: object },
 *   project: object,
 *   layers: Record<string, { id: number, code: string, sequence: number }>,
 *   layerList: object[],
 *   packageId: number,
 * }>}
 */
export async function seedReference(pool) {
  return transaction(pool, async (q) => {
    const company = async (name, kind) =>
      (await q.query('INSERT INTO company (name, kind) VALUES ($1, $2) RETURNING *', [name, kind]))
        .rows[0];
    const companies = {
      contractor: await company('Acme Roadworks', 'CONTRACTOR'),
      otherContractor: await company('Other Builders', 'CONTRACTOR'),
      client: await company('Highway Authority', 'CLIENT'),
    };
    const user = async (key, role, companyId) =>
      (
        await q.query(
          `INSERT INTO app_user (email, password_hash, name, role, company_id)
           VALUES ($1, $2, $3, $4, $5) RETURNING *`,
          [`${key.toLowerCase()}@example.test`, DEV_HASH, `Fixture ${key}`, role, companyId],
        )
      ).rows[0];
    const users = {
      contractor: await user('contractor', 'CONTRACTOR', companies.contractor.id),
      otherContractor: await user('other', 'CONTRACTOR', companies.otherContractor.id),
      engineer: await user('engineer', 'ENGINEER', companies.client.id),
      engineer2: await user('engineer2', 'ENGINEER', companies.client.id),
      outsider: await user('outsider', 'ENGINEER', companies.client.id),
      pm: await user('pm', 'PROJECT_MANAGER', companies.client.id),
      admin: await user('admin', 'ADMIN', null),
    };
    const project = (
      await q.query(
        `INSERT INTO project (code, name) VALUES ('NH-44', 'Fixture highway') RETURNING *`,
      )
    ).rows[0];
    const layerList = [];
    for (const layer of LAYERS) {
      const { rows } = await q.query(
        'INSERT INTO layer (code, name, sequence) VALUES ($1, $2, $3) RETURNING *',
        [layer.code, layer.name, layer.sequence],
      );
      layerList.push(rows[0]);
    }
    const layers = Object.fromEntries(layerList.map((l) => [l.code, l]));
    const ref = { companies, users, project, layers, layerList };
    ref.packageId = await insertPackage(q, ref, {});
    return ref;
  });
}

async function insertPackage(q, ref, { code, engineers }) {
  const pkgCode = code ?? `P${randomBytes(4).toString('hex').toUpperCase()}`;
  const { rows } = await q.query(
    `INSERT INTO package (project_id, code, name, contractor_company_id)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [ref.project.id, pkgCode, `Package ${pkgCode}`, ref.companies.contractor.id],
  );
  const packageId = rows[0].id;
  for (const engineer of engineers ?? [ref.users.engineer, ref.users.engineer2]) {
    await q.query('INSERT INTO package_engineer (package_id, user_id) VALUES ($1, $2)', [
      packageId,
      engineer.id,
    ]);
  }
  return packageId;
}

/**
 * Creates another package (0-20000, contractor company of `ref`) with the
 * given engineers assigned (default: engineer and engineer2). Tests use a
 * fresh package each so they never see each other's coverage.
 * @returns {Promise<number>} package id
 */
export async function createPackage(pool, ref, { code, engineers } = {}) {
  return transaction(pool, (q) => insertPackage(q, ref, { code, engineers }));
}

// ---------------------------------------------------------------- reads

/** Parses an int4multirange / int4range text into [[start, end], ...]. */
export function parseRanges(text) {
  if (text === null || text === undefined) return null;
  return [...String(text).matchAll(/\[(-?\d+),(-?\d+)\)/g)].map((m) => [
    Number(m[1]),
    Number(m[2]),
  ]);
}

/** The current RFI row. */
export async function getRfi(q, rfi) {
  return (await q.query('SELECT * FROM rfi WHERE id = $1', [idOf(rfi)])).rows[0];
}

/**
 * Calls one of the rt_ coverage functions and parses the result.
 * @param {'rt_effective_approved'|'rt_open_risk'|'rt_certified'} fn
 * @returns {Promise<Array<[number, number]>>}
 */
export async function coverage(q, fn, packageId, layerId, at = 'infinity') {
  if (!['rt_effective_approved', 'rt_open_risk', 'rt_certified'].includes(fn)) {
    throw new Error(`unknown coverage function ${fn}`);
  }
  const { rows } = await q.query(`SELECT ${fn}($1, $2, $3::timestamptz)::text AS r`, [
    packageId,
    layerId,
    tsParam(at),
  ]);
  return parseRanges(rows[0].r);
}

/** rt_live_range of one RFI, parsed. */
export async function liveRange(q, rfi) {
  const { rows } = await q.query('SELECT rt_live_range($1)::text AS r', [idOf(rfi)]);
  return parseRanges(rows[0].r);
}

/** rt_package_invariant_breaches, with stretches parsed. */
export async function invariantBreaches(q, packageId) {
  const { rows } = await q.query(
    `SELECT invariant, layer_id, rfi_id, stretches::text AS stretches
     FROM rt_package_invariant_breaches($1)`,
    [packageId],
  );
  return rows.map((r) => ({ ...r, stretches: parseRanges(r.stretches) }));
}

// ---------------------------------------------------------------- RFIs

/**
 * Creates a new RFI (revision 0, DRAFT), allocating the next serial of
 * (package, layer) from rfi_counter.
 * @param {{ packageId: number, layerId: number, startM: number, endM: number,
 *   createdBy?: string, description?: string }} input
 */
export async function createRfi(q, { packageId, layerId, startM, endM, createdBy, description }) {
  const { rows: counter } = await q.query(
    `INSERT INTO rfi_counter (package_id, layer_id, next_serial) VALUES ($1, $2, 2)
     ON CONFLICT (package_id, layer_id) DO UPDATE SET next_serial = rfi_counter.next_serial + 1
     RETURNING next_serial - 1 AS serial`,
    [packageId, layerId],
  );
  const id = randomUUID();
  const { rows } = await q.query(
    `INSERT INTO rfi (id, package_id, layer_id, serial, root_rfi_id, start_m, end_m, description, created_by)
     VALUES ($1, $2, $3, $4, $1, $5, $6, $7, coalesce($8::uuid, ${CMD_ACTOR}))
     RETURNING *`,
    [id, packageId, layerId, counter[0].serial, startM, endM, description ?? '', createdBy ?? null],
  );
  return rows[0];
}

/**
 * Creates a revision (child) of `parent` in DRAFT: same package, layer,
 * serial and root, revision = highest in the tree + 1 (overridable to prove
 * the refusals).
 * @param {{ origin: 'REJECTION_REVISION'|'PARTIAL_LEFTOVER'|'REVOCATION_REWORK',
 *   startM?: number, endM?: number, originRevocationId?: string, createdBy?: string,
 *   revision?: number, rootRfiId?: string }} input range defaults to the parent's
 */
export async function createRevision(q, parent, input) {
  const p = await getRfi(q, parent);
  const { rows: maxRows } = await q.query(
    'SELECT max(revision) AS m FROM rfi WHERE root_rfi_id = $1',
    [p.root_rfi_id],
  );
  const { rows } = await q.query(
    `INSERT INTO rfi (package_id, layer_id, serial, revision, parent_rfi_id, root_rfi_id, origin,
                      origin_revocation_id, start_m, end_m, description, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, coalesce($12::uuid, ${CMD_ACTOR}))
     RETURNING *`,
    [
      p.package_id,
      p.layer_id,
      p.serial,
      input.revision ?? maxRows[0].m + 1,
      p.id,
      input.rootRfiId ?? p.root_rfi_id,
      input.origin,
      input.originRevocationId ?? null,
      input.startM ?? p.start_m,
      input.endM ?? p.end_m,
      p.description,
      input.createdBy ?? null,
    ],
  );
  return rows[0];
}

/** DRAFT edit of the range (BR-11). */
export async function editRange(q, rfi, { startM, endM }) {
  const { rows } = await q.query(
    `UPDATE rfi SET start_m = $2, end_m = $3, version = version + 1, updated_at = coalesce(${CMD_AT}, now())
     WHERE id = $1 RETURNING *`,
    [idOf(rfi), startM, endM],
  );
  return rows[0];
}

/**
 * Low-level RFI update for tests that need an arbitrary (possibly illegal)
 * row change: `fields` maps column names to values. The version is bumped
 * by one unless `fields.version` is given.
 */
export async function updateRfi(q, rfi, fields) {
  const columns = Object.keys(fields);
  const sets = columns.map((column, i) => `${quoteIdent(column)} = $${i + 2}`);
  if (!columns.includes('version')) sets.push('version = version + 1');
  const { rows } = await q.query(`UPDATE rfi SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, [
    idOf(rfi),
    ...columns.map((c) => (fields[c] instanceof Date ? fields[c].toISOString() : fields[c])),
  ]);
  return rows[0];
}

/** Sets a new status with the given extra assignments (internal). */
async function setStatus(q, rfi, status, assignments = '', params = []) {
  const { rows } = await q.query(
    `UPDATE rfi SET status = $2, version = version + 1, updated_at = coalesce(${CMD_AT}, now())
       ${assignments}
     WHERE id = $1 RETURNING *`,
    [idOf(rfi), status, ...params],
  );
  if (rows.length === 0) throw new Error(`RFI ${idOf(rfi)} not found`);
  return rows[0];
}

/** DRAFT -> SUBMITTED. */
export function submit(q, rfi, { at } = {}) {
  return setStatus(q, rfi, 'SUBMITTED', `, submitted_at = coalesce($3::timestamptz, ${CMD_AT})`, [
    tsParam(at),
  ]);
}

/** SUBMITTED -> SCHEDULED (scheduled_for defaults to one day after the command). */
export function schedule(q, rfi, { by, at, scheduledFor } = {}) {
  return setStatus(
    q,
    rfi,
    'SCHEDULED',
    `, scheduled_by = coalesce($3::uuid, ${CMD_ACTOR}),
       scheduled_for = coalesce($4::timestamptz, coalesce($5::timestamptz, ${CMD_AT}) + interval '1 day')`,
    [by ?? null, tsParam(scheduledFor), tsParam(at)],
  );
}

/** SCHEDULED -> INSPECTED. */
export function inspect(q, rfi, { by, at, notes } = {}) {
  return setStatus(
    q,
    rfi,
    'INSPECTED',
    `, inspected_by = coalesce($3::uuid, ${CMD_ACTOR}),
       inspected_at = coalesce($4::timestamptz, ${CMD_AT}), inspection_notes = $5`,
    [by ?? null, tsParam(at), notes ?? 'Inspected on site'],
  );
}

/** INSPECTED -> REJECTED. */
export function reject(q, rfi, { by, at, reason } = {}) {
  return setStatus(
    q,
    rfi,
    'REJECTED',
    `, decided_by = coalesce($3::uuid, ${CMD_ACTOR}),
       decided_at = coalesce($4::timestamptz, ${CMD_AT}), decision_reason = $5`,
    [by ?? null, tsParam(at), reason ?? 'Compaction below specification'],
  );
}

/** Inserts an approval segment for `rfi` over [startM, endM) (default: its range). */
export async function insertSegment(q, rfi, { startM, endM, by, at, packageId, layerId } = {}) {
  const r = await getRfi(q, rfi);
  const { rows } = await q.query(
    `INSERT INTO approval_segment (rfi_id, package_id, layer_id, start_m, end_m, approved_by, approved_at)
     VALUES ($1, $2, $3, $4, $5, coalesce($6::uuid, ${CMD_ACTOR}), coalesce($7::timestamptz, ${CMD_AT}))
     RETURNING *`,
    [
      r.id,
      packageId ?? r.package_id,
      layerId ?? r.layer_id,
      startM ?? r.start_m,
      endM ?? r.end_m,
      by ?? null,
      tsParam(at),
    ],
  );
  return rows[0];
}

/** INSPECTED -> APPROVED plus its approval segment (the whole range). */
export async function approve(q, rfi, { by, at } = {}) {
  const updated = await setStatus(
    q,
    rfi,
    'APPROVED',
    `, decided_by = coalesce($3::uuid, ${CMD_ACTOR}), decided_at = coalesce($4::timestamptz, ${CMD_AT})`,
    [by ?? null, tsParam(at)],
  );
  const segment = await insertSegment(q, updated, { by, at });
  return { rfi: updated, segment };
}

/**
 * INSPECTED -> PARTLY_APPROVED: segment [startM, endM) (a proper sub-range)
 * and, unless `leftovers: false`, one PARTIAL_LEFTOVER draft per leftover
 * piece in chainage order.
 */
export async function partApprove(q, rfi, { startM, endM, by, at, reason, leftovers = true }) {
  const updated = await setStatus(
    q,
    rfi,
    'PARTLY_APPROVED',
    `, decided_by = coalesce($3::uuid, ${CMD_ACTOR}),
       decided_at = coalesce($4::timestamptz, ${CMD_AT}), decision_reason = $5`,
    [by ?? null, tsParam(at), reason ?? 'Only part of the stretch is ready'],
  );
  const segment = await insertSegment(q, updated, { startM, endM, by, at });
  const children = [];
  if (leftovers) {
    const pieces = [
      [updated.start_m, startM],
      [endM, updated.end_m],
    ].filter(([s, e]) => s < e);
    for (const [s, e] of pieces) {
      children.push(
        await createRevision(q, updated, { origin: 'PARTIAL_LEFTOVER', startM: s, endM: e }),
      );
    }
  }
  return { rfi: updated, segment, leftovers: children };
}

const STEPS = ['DRAFT', 'SUBMITTED', 'SCHEDULED', 'INSPECTED'];

/**
 * Walks `rfi` forward to `to` (SUBMITTED, SCHEDULED, INSPECTED, APPROVED or
 * REJECTED) through every intermediate status.
 * @returns {Promise<{ rfi: object, segment?: object }>}
 */
export async function advance(q, rfi, to) {
  let row = await getRfi(q, rfi);
  const target = ['APPROVED', 'REJECTED'].includes(to) ? 'INSPECTED' : to;
  const steps = { SUBMITTED: submit, SCHEDULED: schedule, INSPECTED: inspect };
  while (STEPS.indexOf(row.status) < STEPS.indexOf(target)) {
    row = await steps[STEPS[STEPS.indexOf(row.status) + 1]](q, row);
  }
  if (to === 'APPROVED') return approve(q, row);
  if (to === 'REJECTED') return { rfi: await reject(q, row) };
  return { rfi: row };
}

/** Creates an RFI and walks it to `to` (default APPROVED) in the running command. */
export async function rfiIn(q, { to = 'APPROVED', ...input }) {
  const created = await createRfi(q, input);
  return advance(q, created, to);
}

/** Shorthand: a new APPROVED RFI with its segment. */
export const approvedRfi = (q, input) => rfiIn(q, { ...input, to: 'APPROVED' });

/**
 * Approves `layers` (codes or layer rows, bottom first) over [startM, endM)
 * in order, so each layer stands on certified ground.
 * @returns {Promise<Record<string, { rfi: object, segment: object }>>} by layer code
 */
export async function buildStack(q, ref, { packageId, layers, startM, endM }) {
  const out = {};
  for (const layer of layers) {
    const row = typeof layer === 'string' ? ref.layers[layer] : layer;
    out[row.code] = await approvedRfi(q, { packageId, layerId: row.id, startM, endM });
  }
  return out;
}

// ---------------------------------------------------------------- Variant B

/**
 * Inserts one revocation of `segment` over [startM, endM) and, unless
 * `updateStatus: false`, moves the RFI to PARTLY_APPROVED or REVOKED as the
 * remaining approval dictates. Flags are raised separately (raiseFlag /
 * flagAbove).
 * @param {{ startM: number, endM: number, by?: string, at?: Date|string,
 *   source?: 'LAB_TEST'|'FLAG_RESOLUTION', sourceFlagId?: string, labTestRef?: string,
 *   reason?: string, operationId?: string, updateStatus?: boolean,
 *   packageId?: number, layerId?: number }} input
 */
export async function revoke(q, segment, input) {
  const { rows: segRows } = await q.query('SELECT * FROM approval_segment WHERE id = $1', [
    idOf(segment),
  ]);
  const seg = segRows[0];
  const source = input.source ?? 'LAB_TEST';
  const { rows } = await q.query(
    `INSERT INTO revocation (approval_segment_id, operation_id, package_id, layer_id, start_m, end_m,
                             source, source_flag_id, reason, lab_test_ref, revoked_by, revoked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             coalesce($11::uuid, ${CMD_ACTOR}), coalesce($12::timestamptz, ${CMD_AT}))
     RETURNING *`,
    [
      seg.id,
      input.operationId ?? randomUUID(),
      input.packageId ?? seg.package_id,
      input.layerId ?? seg.layer_id,
      input.startM,
      input.endM,
      source,
      input.sourceFlagId ?? null,
      input.reason ?? 'Lab test failed',
      input.labTestRef ?? (source === 'LAB_TEST' ? 'LAB-0001' : null),
      input.by ?? null,
      tsParam(input.at),
    ],
  );
  if (input.updateStatus !== false) {
    const rfi = await getRfi(q, seg.rfi_id);
    const live = await liveRange(q, rfi);
    const status = live.length === 0 ? 'REVOKED' : 'PARTLY_APPROVED';
    if (rfi.status !== status) await setStatus(q, rfi, status);
  }
  return rows[0];
}

/**
 * Inserts one risk flag piece on `rfi` for `revocation` (raised at the
 * revocation time unless `raisedAt` is given).
 */
export async function raiseFlag(
  q,
  { rfi, revocation, startM, endM, raisedAt, packageId, layerId },
) {
  const r = await getRfi(q, rfi);
  const { rows } = await q.query(
    `INSERT INTO risk_flag (rfi_id, revocation_id, package_id, layer_id, start_m, end_m, raised_at)
     VALUES ($1, $2, $3, $4, $5, $6,
             coalesce($7::timestamptz, (SELECT revoked_at FROM revocation WHERE id = $2)))
     RETURNING *`,
    [
      r.id,
      idOf(revocation),
      packageId ?? r.package_id,
      layerId ?? r.layer_id,
      startM,
      endM,
      tsParam(raisedAt),
    ],
  );
  return rows[0];
}

/**
 * The cascade of §11 step 4 in SQL: flags every live RFI on every layer
 * above the revocation's layer with each contiguous piece of
 * (revocation range ∩ live range), exactly as revocationImpact plans it.
 * @returns {Promise<object[]>} the inserted flags
 */
export async function flagAbove(q, revocation) {
  const { rows } = await q.query(
    `INSERT INTO risk_flag (rfi_id, revocation_id, package_id, layer_id, start_m, end_m, raised_at)
     SELECT x.id, v.id, x.package_id, x.layer_id, lower(p.r), upper(p.r), v.revoked_at
     FROM revocation v
     JOIN layer lv ON lv.id = v.layer_id
     JOIN rfi x ON x.package_id = v.package_id
     JOIN layer lx ON lx.id = x.layer_id AND lx.sequence > lv.sequence
     CROSS JOIN LATERAL unnest(rt_live_range(x.id) * int4multirange(v.chainage)) AS p(r)
     WHERE v.id = $1
     ORDER BY lx.sequence, lower(p.r), x.id
     RETURNING *`,
    [idOf(revocation)],
  );
  return rows;
}

/**
 * Resolves an open flag (write-once).
 * @param {{ resolution: 'CLEARED'|'REVOKED'|'SUPERSEDED', by?: string|null, at?: Date|string,
 *   note?: string, revocationId?: string }} input `by: null` leaves resolved_by empty
 *   (allowed for SUPERSEDED); otherwise it defaults to the command actor.
 */
export async function resolveFlag(q, flag, { resolution, by, at, note, revocationId }) {
  const { rows } = await q.query(
    `UPDATE risk_flag
     SET resolution = $2,
         resolved_at = coalesce($3::timestamptz, ${CMD_AT}),
         resolved_by = CASE WHEN $4::boolean THEN NULL ELSE coalesce($5::uuid, ${CMD_ACTOR}) END,
         resolution_note = $6,
         resolution_revocation_id = $7
     WHERE id = $1 RETURNING *`,
    [
      idOf(flag),
      resolution,
      tsParam(at),
      by === null,
      by ?? null,
      note ?? (resolution === 'CLEARED' ? 'Lower layer re-certified' : null),
      revocationId ?? null,
    ],
  );
  return rows[0];
}
