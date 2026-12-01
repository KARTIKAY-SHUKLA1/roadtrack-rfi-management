// Shared helpers for the M4 RFI integration tests: the seeded database of
// the auth tests (one per file), the real app with an injected, monotonic
// command clock, a signed-in client per seeded user, small wrappers for the
// /api/v1/rfis routes, and raw-SQL readers to check what was (not) written.
//
// Ranges: tests on one file share a database, so each test takes fresh
// chainage from `env.nextRange()` (100 m slots on PKG-1/PKG-2 away from the
// seeded panel area 10+000-11+000) unless it deliberately uses the panel.
import pino from 'pino';
import { expect } from 'vitest';
import { formatChainage } from '@roadtrack/shared';
import { command as factsCommand } from '../support/facts.js';
import { API, EMAILS, SECRET, ORIGIN, setupSeededDatabase, signedIn } from '../auth/support.js';

export const RFIS = `${API}/rfis`;
export const NOT_FOUND_BODY = Object.freeze({
  error: { code: 'NOT_FOUND', message: 'Not found.' },
});
export const KEYS = Object.freeze(Object.keys(EMAILS));

export const ch = (metres) => formatChainage(metres);

/**
 * A command clock that moves one second forward on every call; `clock.last`
 * is the value it returned last (the command time of the latest command).
 */
export function makeClock(startMs) {
  let t = startMs;
  const clock = () => {
    t += 1000;
    clock.last = new Date(t);
    return clock.last;
  };
  clock.peek = () => new Date(t);
  return clock;
}

/** The time in IST as HH:MM:SS, computed independently of src/rfi/stale.js. */
export function istTime(date) {
  const d = new Date(new Date(date).getTime() + 330 * 60_000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/**
 * Seeded database + app + one signed-in client per seeded user.
 * @returns {Promise<object>} env
 */
export async function setupRfiEnv() {
  const base = await setupSeededDatabase();
  const pool = base.db.pool;

  const users = {};
  const { rows: userRows } = await pool.query('SELECT id, email, name, role FROM app_user');
  for (const key of KEYS) users[key] = userRows.find((u) => u.email === EMAILS[key]);
  const pkg = Object.fromEntries(
    (await pool.query('SELECT id, code FROM package')).rows.map((r) => [r.code, r.id]),
  );
  const layer = Object.fromEntries(
    (await pool.query('SELECT id, code FROM layer')).rows.map((r) => [r.code, r.id]),
  );

  // Start the command clock after every seeded fact and every audit row.
  const { rows: latest } = await pool.query(`
    SELECT greatest(
      (SELECT max(changed_at) FROM rfi_status_history),
      (SELECT max(created_at) FROM audit_log),
      (SELECT max(approved_at) FROM approval_segment)) AS m`);
  const start = Math.max(Date.now(), latest[0].m ? latest[0].m.getTime() : 0);
  const clock = makeClock(Math.floor(start / 1000) * 1000 + 60_000);

  const { createApp } = await import('../../../src/app.js');
  const { createAuthConfig } = await import('../../../src/auth/config.js');
  const auth = createAuthConfig({ jwtSecret: SECRET, production: false, allowedOrigins: [ORIGIN] });
  const app = createApp({
    db: { ping: async () => {} },
    prisma: base.prisma,
    auth,
    logger: pino({ level: 'silent' }),
    clock,
  });

  const as = {};
  for (const key of KEYS) as[key] = await signedIn(app, EMAILS[key]);

  // 100 m slots per package, skipping the panel area 9+000-12+000.
  const cursor = {};
  function nextRange(packageCode = 'PKG-1', length = 100) {
    let s = cursor[packageCode] ?? 0;
    if (s + length > 9000 && s < 12000) s = 12000;
    if (s + length > 20000) throw new Error(`no free chainage left on ${packageCode}`);
    cursor[packageCode] = s + length + 100; // a gap, so slots never touch
    return { start: s, end: s + length, from: ch(s), to: ch(s + length) };
  }

  const env = {
    prisma: base.prisma,
    pool,
    app,
    auth,
    clock,
    users,
    pkg,
    layer,
    as,
    nextRange,
    close: () => base.close(),
  };
  env.api = rfiApi(env);
  return env;
}

/** Thin wrappers around the routes; each returns the supertest response. */
export function rfiApi(env) {
  const client = (who) => (typeof who === 'string' ? env.as[who] : who);
  return {
    list: (who, query = '') => client(who).get(`${RFIS}${query}`),
    get: (who, id) => client(who).get(`${RFIS}/${id}`),
    create: (who, body, options) => client(who).post(RFIS, body, options),
    patch: (who, id, body, options) => client(who).write('patch', `${RFIS}/${id}`, body, options),
    act: (who, id, action, body, options) =>
      client(who).post(`${RFIS}/${id}/${action}`, body, options),
  };
}

/** The input every action needs besides expectedVersion. */
export function actionInput(action) {
  switch (action) {
    case 'schedule':
      return { scheduledFor: '2027-01-15T04:30:00.000Z' };
    case 'inspect':
      return { inspectionNotes: 'Compaction verified at three points.' };
    case 'reject':
      return { reason: 'Density below specification.' };
    default:
      return {};
  }
}

/**
 * Creates a DRAFT through the API (contractor of the package) and returns
 * the detail body. Defaults: PKG-1, EMBANKMENT, a fresh range.
 */
export async function createDraft(
  env,
  { pkg = 'PKG-1', layer = 'EMBANKMENT', range, description, as } = {},
) {
  const r = range ?? env.nextRange(pkg);
  const who = as ?? (pkg === 'PKG-1' ? 'conAlpha' : 'conBeta');
  const body = { packageId: env.pkg[pkg], layerId: env.layer[layer], from: r.from, to: r.to };
  if (description !== undefined) body.description = description;
  const res = await env.api.create(who, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.rfi;
}

const NEXT = {
  DRAFT: ['submit', 'SUBMITTED'],
  SUBMITTED: ['schedule', 'SCHEDULED'],
  SCHEDULED: ['inspect', 'INSPECTED'],
};

/**
 * Walks an RFI forward through the API to `to` (SUBMITTED ... APPROVED or
 * REJECTED) with the right actor for each step. Returns the latest detail.
 */
export async function advance(env, rfi, to, { contractor, engineer } = {}) {
  const pkgCode = rfi.packageCode;
  const con = contractor ?? (pkgCode === 'PKG-1' ? 'conAlpha' : 'conBeta');
  const eng = engineer ?? 'eng1';
  let current = rfi;
  const target = ['APPROVED', 'REJECTED'].includes(to) ? 'INSPECTED' : to;
  const order = ['DRAFT', 'SUBMITTED', 'SCHEDULED', 'INSPECTED'];
  while (order.indexOf(current.status) < order.indexOf(target)) {
    const [action] = NEXT[current.status];
    const who = action === 'submit' ? con : eng;
    const res = await env.api.act(who, current.id, action, {
      expectedVersion: current.version,
      ...actionInput(action),
    });
    expect(res.status, `${action}: ${JSON.stringify(res.body)}`).toBe(200);
    current = res.body.rfi;
  }
  if (to === 'APPROVED' || to === 'REJECTED') {
    const action = to === 'APPROVED' ? 'approve' : 'reject';
    const res = await env.api.act(eng, current.id, action, {
      expectedVersion: current.version,
      ...actionInput(action),
    });
    expect(res.status, `${action}: ${JSON.stringify(res.body)}`).toBe(200);
    current = res.body.rfi;
  }
  return current;
}

/** Creates a draft and walks it to `to` (DRAFT for none). */
export async function rfiIn(env, to, options = {}) {
  const draft = await createDraft(env, options);
  return to === 'DRAFT' ? draft : advance(env, draft, to, options);
}

/** Raw facts written through facts.js under the package lock, at the command clock. */
export function facts(env, { pkg = 'PKG-1', actor = 'eng1' } = {}, fn) {
  return factsCommand(
    env.pool,
    { packageId: env.pkg[pkg], actorId: env.users[actor].id, at: env.clock() },
    fn,
  );
}

// ---------------------------------------------------------------- readers

export async function rfiRow(env, id) {
  return (await env.pool.query('SELECT * FROM rfi WHERE id = $1', [id])).rows[0];
}

export async function auditRows(env, entityId, entityType = 'rfi') {
  const { rows } = await env.pool.query(
    'SELECT * FROM audit_log WHERE entity_type = $1 AND entity_id = $2 ORDER BY id',
    [entityType, String(entityId)],
  );
  return rows;
}

export async function historyRows(env, rfiId) {
  const { rows } = await env.pool.query(
    'SELECT * FROM rfi_status_history WHERE rfi_id = $1 ORDER BY id',
    [rfiId],
  );
  return rows;
}

/**
 * Everything a refused command could have touched: the target RFI row and
 * the size of every written table. Equal snapshots = nothing changed.
 */
export async function snapshot(env, rfiId) {
  const { rows } = await env.pool.query(`
    SELECT (SELECT count(*) FROM audit_log)::int AS audit,
           (SELECT count(*) FROM rfi)::int AS rfis,
           (SELECT count(*) FROM rfi_status_history)::int AS history,
           (SELECT count(*) FROM approval_segment)::int AS segments,
           (SELECT count(*) FROM risk_flag WHERE resolved_at IS NOT NULL)::int AS resolved_flags,
           (SELECT coalesce(sum(next_serial), 0) FROM rfi_counter)::int AS counters`);
  return { counts: rows[0], rfi: rfiId ? await rfiRow(env, rfiId) : null };
}

/** Asserts an error envelope with the given status and code; returns the error. */
export function expectError(res, status, code) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error?.code, JSON.stringify(res.body)).toBe(code);
  return res.body.error;
}
