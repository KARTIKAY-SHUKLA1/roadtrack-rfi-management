// The development seed (src/db/seed.js) against a fresh, migrated database:
// it creates the documented data, walks the sample RFIs through the real
// triggers, and a second run changes nothing at all.
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_URL, createTestDatabase } from '../support/db.js';

// Every table the seed may touch (all application tables).
const TABLES = [
  'company',
  'app_user',
  'project',
  'package',
  'package_engineer',
  'layer',
  'rfi_counter',
  'rfi',
  'approval_segment',
  'revocation',
  'risk_flag',
  'rfi_status_history',
  'plan',
  'plan_entry',
  'audit_log',
];

/** Full, ordered contents of every table, for an exact before/after comparison. */
async function snapshot(pool) {
  const result = {};
  for (const table of TABLES) {
    const { rows } = await pool.query(
      `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]'::jsonb) AS rows
       FROM ${table} t`,
    );
    result[table] = rows[0].rows;
  }
  return result;
}

async function count(pool, table) {
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ${table}`);
  return rows[0].n;
}

/** The same database, every statement run as the roadtrack_app role (DB15 grants). */
function asAppRole(url) {
  const u = new URL(url);
  u.searchParams.set('options', '-c role=roadtrack_app');
  return u.toString();
}

describe.skipIf(!TEST_URL)('development seed', () => {
  let db;
  let prisma;
  let seed;
  let data;
  let firstRun;
  let secondRun;
  let afterFirst;
  let afterSecond;

  beforeAll(async () => {
    ({ seed } = await import('../../../src/db/seed.js'));
    data = await import('../../../src/db/seedData.js');
    const { createPrisma } = await import('../../../src/db/client.js');
    db = await createTestDatabase();
    // Like Docker: the seed runs as the least-privilege application role.
    prisma = createPrisma({ connectionString: asAppRole(db.url), max: 2 });
    firstRun = await seed({ prisma });
    afterFirst = await snapshot(db.pool);
    secondRun = await seed({ prisma });
    afterSecond = await snapshot(db.pool);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await db?.drop();
  });

  it('runs as roadtrack_app, not as the owner', async () => {
    const [{ current_user: user }] = await prisma.$queryRaw`SELECT current_user`;
    expect(user).toBe('roadtrack_app');
  });

  it('creates the documented reference data and sample workflow on the first run', async () => {
    expect(firstRun).toEqual({
      companies: 3,
      projects: 1,
      layers: 6,
      users: 7,
      packages: 2,
      assignments: 4,
      rfis: 4,
      steps: 20,
      revocations: 0, // the demo story is off unless seed({ demo: true })
      plans: 0,
    });
    const expected = {
      company: 3,
      app_user: 7,
      project: 1,
      package: 2,
      layer: 6,
      package_engineer: 4,
      rfi_counter: 3,
      rfi: 4,
      approval_segment: 4,
      revocation: 0,
      risk_flag: 0,
      // 4 RFIs × (insert + 4 status changes)
      rfi_status_history: 20,
      plan: 0,
      plan_entry: 0,
      // reference rows (3 + 1 + 6 + 7 + 2 + 4) + one per RFI step (20)
      audit_log: 43,
    };
    for (const [table, n] of Object.entries(expected)) {
      expect({ table, n: await count(db.pool, table) }).toEqual({ table, n });
    }
  });

  it('creates the layers in order and both packages with their contractors', async () => {
    const { rows: layers } = await db.pool.query(
      'SELECT code, name, sequence FROM layer ORDER BY sequence',
    );
    expect(layers).toEqual([
      { code: 'EMBANKMENT', name: 'Embankment', sequence: 1 },
      { code: 'SUBGRADE', name: 'Subgrade', sequence: 2 },
      { code: 'GSB', name: 'GSB', sequence: 3 },
      { code: 'WMM', name: 'WMM', sequence: 4 },
      { code: 'DBM', name: 'DBM', sequence: 5 },
      { code: 'BC', name: 'BC', sequence: 6 },
    ]);
    const { rows: packages } = await db.pool.query(
      `SELECT p.code, p.start_m, p.end_m, c.kind
       FROM package p JOIN company c ON c.id = p.contractor_company_id ORDER BY p.code`,
    );
    expect(packages).toEqual([
      { code: 'PKG-1', start_m: 0, end_m: 20000, kind: 'CONTRACTOR' },
      { code: 'PKG-2', start_m: 0, end_m: 20000, kind: 'CONTRACTOR' },
    ]);
    const { rows: assignments } = await db.pool.query(
      `SELECT p.code, u.email FROM package_engineer pe
       JOIN package p ON p.id = pe.package_id JOIN app_user u ON u.id = pe.user_id
       ORDER BY p.code, u.email`,
    );
    expect(assignments).toEqual([
      { code: 'PKG-1', email: 'engineer1@roadtrack.local' },
      { code: 'PKG-1', email: 'engineer2@roadtrack.local' },
      { code: 'PKG-2', email: 'engineer1@roadtrack.local' },
      { code: 'PKG-2', email: 'engineer3@roadtrack.local' },
    ]);
  });

  it('a second run creates and changes nothing', () => {
    expect(Object.values(secondRun).every((n) => n === 0)).toBe(true);
    expect(afterSecond).toEqual(afterFirst);
  });

  it('stores bcrypt (cost 12) hashes of the dev password, never the password', async () => {
    const { rows } = await db.pool.query('SELECT email, password_hash FROM app_user');
    expect(rows).toHaveLength(7);
    for (const { password_hash: hash } of rows) {
      expect(hash).not.toContain(data.DEFAULT_SEED_PASSWORD);
      expect(bcrypt.getRounds(hash)).toBe(12);
      expect(await bcrypt.compare(data.DEFAULT_SEED_PASSWORD, hash)).toBe(true);
    }
    const { rows: audit } = await db.pool.query(
      "SELECT new_value::text AS v FROM audit_log WHERE entity_type = 'user'",
    );
    expect(audit).toHaveLength(7);
    for (const { v } of audit) expect(v).not.toMatch(/password|\$2[aby]\$/);
  });

  it('walks every sample RFI DRAFT → APPROVED with status history at the fixed times', async () => {
    const { rows } = await db.pool.query(
      `SELECT l.code AS layer, r.serial, r.status, r.version, r.start_m, r.end_m,
              array_agg(h.from_status::text || '>' || h.to_status::text ORDER BY h.changed_at) AS steps,
              array_agg(h.changed_at ORDER BY h.changed_at) AS times,
              (SELECT count(*)::int FROM approval_segment s
                WHERE s.rfi_id = r.id AND s.start_m = r.start_m AND s.end_m = r.end_m) AS segments
       FROM rfi r JOIN layer l ON l.id = r.layer_id
       JOIN rfi_status_history h ON h.rfi_id = r.id
       GROUP BY r.id, l.code, l.sequence ORDER BY l.sequence, r.serial`,
    );
    expect(rows.map((r) => [r.layer, r.serial, r.start_m, r.end_m])).toEqual([
      ['EMBANKMENT', 1, 10000, 11000],
      ['SUBGRADE', 1, 10000, 11000],
      ['GSB', 1, 10000, 10500],
      ['GSB', 2, 10700, 11000],
    ]);
    for (const [i, row] of rows.entries()) {
      const def = data.SAMPLE_RFIS[i];
      expect(row.status).toBe('APPROVED');
      expect(row.version).toBe(4);
      expect(row.segments).toBe(1);
      // from_status is NULL on insert, so the first step concatenates to NULL.
      expect(row.steps).toEqual([
        null,
        'DRAFT>SUBMITTED',
        'SUBMITTED>SCHEDULED',
        'SCHEDULED>INSPECTED',
        'INSPECTED>APPROVED',
      ]);
      expect(row.times).toEqual([
        def.createdAt,
        def.submittedAt,
        def.scheduledAt,
        def.inspectedAt,
        def.approvedAt,
      ]);
    }
  });

  it('certified coverage matches the panel baseline', async () => {
    const { rows } = await db.pool.query(
      `SELECT p.code AS package, l.code AS layer, rt_certified(p.id, l.id)::text AS certified
       FROM package p CROSS JOIN layer l ORDER BY p.code, l.sequence`,
    );
    const pkg1 = Object.fromEntries(
      rows.filter((r) => r.package === 'PKG-1').map((r) => [r.layer, r.certified]),
    );
    expect(pkg1).toEqual({
      EMBANKMENT: '{[10000,11000)}',
      SUBGRADE: '{[10000,11000)}',
      GSB: '{[10000,10500),[10700,11000)}',
      WMM: '{}',
      DBM: '{}',
      BC: '{}',
    });
    expect(rows.filter((r) => r.package === 'PKG-2').every((r) => r.certified === '{}')).toBe(true);
    const { rows: breaches } = await db.pool.query(
      "SELECT * FROM package p, rt_package_invariant_breaches(p.id) WHERE p.code = 'PKG-1'",
    );
    expect(breaches).toEqual([]);
  });

  it('refuses to run when NODE_ENV=production', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(seed({ prisma })).rejects.toThrow(/NODE_ENV=production/);
    } finally {
      process.env.NODE_ENV = previous;
    }
    expect(await snapshot(db.pool)).toEqual(afterFirst);
  });
});

describe.skipIf(!TEST_URL)('demo seed (seed({ demo: true }), loaded by the CLI and Docker)', () => {
  let db;
  let prisma;
  let first;
  let second;
  let afterFirst;

  beforeAll(async () => {
    const { seed } = await import('../../../src/db/seed.js');
    const { createPrisma } = await import('../../../src/db/client.js');
    db = await createTestDatabase();
    prisma = createPrisma({ connectionString: asAppRole(db.url), max: 3 });
    first = await seed({ prisma, password: 'demo-password-1', demo: true });
    afterFirst = await snapshot(db.pool);
    second = await seed({ prisma, password: 'demo-password-1', demo: true });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await db?.drop();
  });

  it('creates the demo story once and nothing on the second run', () => {
    expect(first).toMatchObject({ rfis: 12, revocations: 1, plans: 2 });
    expect(Object.values(second).every((n) => n === 0)).toBe(true);
  });

  it('leaves every table identical after the second run', async () => {
    expect(await snapshot(db.pool)).toEqual(afterFirst);
  });

  it('Variant B on PKG-2: GSB revoked on 5+200-5+400, WMM, DBM and BC at risk there, a rework draft', async () => {
    const { rows: flags } = await db.pool.query(
      `SELECT l.code, f.start_m, f.end_m FROM risk_flag f JOIN layer l ON l.id = f.layer_id
       WHERE f.resolved_at IS NULL ORDER BY l.sequence`,
    );
    expect(flags.map((f) => [f.code, f.start_m, f.end_m])).toEqual([
      ['WMM', 5200, 5400],
      ['DBM', 5200, 5400],
      ['BC', 5200, 5400],
    ]);
    const { rows: rework } = await db.pool.query(
      `SELECT status, start_m, end_m FROM rfi WHERE origin = 'REVOCATION_REWORK'`,
    );
    expect(rework).toEqual([{ status: 'DRAFT', start_m: 5200, end_m: 5400 }]);
    const { rows: gsb } = await db.pool.query(
      `SELECT rt_certified(p.id, l.id)::text AS c FROM package p, layer l
       WHERE p.code = 'PKG-2' AND l.code = 'GSB'`,
    );
    expect(gsb[0].c).toBe('{[5000,5200),[5400,6000)}');
  });

  it('keeps the PKG-1 panel area untouched and passes every invariant', async () => {
    const { rows } = await db.pool.query(
      `SELECT count(*)::int AS n FROM rfi r JOIN package p ON p.id = r.package_id JOIN layer l ON l.id = r.layer_id
       WHERE p.code = 'PKG-1' AND l.sequence >= 4`,
    );
    expect(rows[0].n).toBe(0); // no WMM or above on PKG-1: panel steps 2-4 start clean
    const { rows: breaches } = await db.pool.query(
      'SELECT count(*)::int AS n FROM package p, rt_package_invariant_breaches(p.id)',
    );
    expect(breaches[0].n).toBe(0);
    expect(await count(db.pool, 'plan')).toBe(2);
  });
});
