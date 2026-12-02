// Development seed data (pure data, no I/O). Every company, person and project
// here is fictional. Natural keys make the seed idempotent: company name,
// user email, project code, package code, layer code, and for RFIs
// (package, layer, serial).
//
// The sample workflow reproduces the panel scenario on PKG-1:
//   EMBANKMENT and SUBGRADE approved on 10+000–11+000,
//   GSB approved on 10+000–10+500 and 10+700–11+000 (gap 10+500–10+700).
// All times are fixed UTC instants in November 2026, so every run writes the
// same facts.

/** Dev-only default password of every seeded user (override: SEED_USER_PASSWORD). */
export const DEFAULT_SEED_PASSWORD = 'roadtrack-dev-only';

/** bcrypt cost factor for seeded password hashes. */
export const BCRYPT_COST = 12;

/** Clock of the reference data (companies, users, packages, layers, assignments). */
export const REFERENCE_AT = new Date('2026-11-01T00:00:00.000Z');

export const COMPANIES = Object.freeze([
  { key: 'client', name: 'Demo Highways Authority', kind: 'CLIENT' },
  { key: 'alpha', name: 'Alpha Demo Constructions', kind: 'CONTRACTOR' },
  { key: 'beta', name: 'Beta Demo Infraworks', kind: 'CONTRACTOR' },
]);

export const PROJECT = Object.freeze({ code: 'DEMO-HW-1', name: 'Demo Highway Upgrade' });

export const LAYERS = Object.freeze([
  { code: 'EMBANKMENT', name: 'Embankment', sequence: 1 },
  { code: 'SUBGRADE', name: 'Subgrade', sequence: 2 },
  { code: 'GSB', name: 'GSB', sequence: 3 },
  { code: 'WMM', name: 'WMM', sequence: 4 },
  { code: 'DBM', name: 'DBM', sequence: 5 },
  { code: 'BC', name: 'BC', sequence: 6 },
]);

export const PACKAGES = Object.freeze([
  { code: 'PKG-1', name: 'Package 1 (0+000 to 20+000)', contractor: 'alpha' },
  { code: 'PKG-2', name: 'Package 2 (0+000 to 20+000)', contractor: 'beta' },
]);

/** `company` is a COMPANIES key (or null). */
export const USERS = Object.freeze([
  {
    key: 'admin',
    email: 'admin@roadtrack.local',
    name: 'Asha Admin',
    role: 'ADMIN',
    company: 'client',
  },
  {
    key: 'pm',
    email: 'pm@roadtrack.local',
    name: 'Prakash Manager',
    role: 'PROJECT_MANAGER',
    company: 'client',
  },
  {
    key: 'eng1',
    email: 'engineer1@roadtrack.local',
    name: 'Esha Engineer',
    role: 'ENGINEER',
    company: 'client',
  },
  {
    key: 'eng2',
    email: 'engineer2@roadtrack.local',
    name: 'Ravi Engineer',
    role: 'ENGINEER',
    company: 'client',
  },
  {
    key: 'eng3',
    email: 'engineer3@roadtrack.local',
    name: 'Meera Engineer',
    role: 'ENGINEER',
    company: 'client',
  },
  {
    key: 'conAlpha',
    email: 'contractor.alpha@roadtrack.local',
    name: 'Arjun Contractor',
    role: 'CONTRACTOR',
    company: 'alpha',
  },
  {
    key: 'conBeta',
    email: 'contractor.beta@roadtrack.local',
    name: 'Bina Contractor',
    role: 'CONTRACTOR',
    company: 'beta',
  },
]);

/** Engineer assignments: [package code, user key]. */
export const ASSIGNMENTS = Object.freeze([
  ['PKG-1', 'eng1'],
  ['PKG-2', 'eng1'],
  ['PKG-1', 'eng2'],
  ['PKG-2', 'eng3'],
]);

const at = (iso) => new Date(iso);

/**
 * Builds the fixed timeline of one RFI walked DRAFT → APPROVED. `day` is the
 * day of November 2026 it is raised on; the inspection is the next day.
 */
function approvedTimeline(day) {
  const d = String(day).padStart(2, '0');
  const next = String(day + 1).padStart(2, '0');
  return {
    createdAt: at(`2026-11-${d}T04:30:00.000Z`),
    submittedAt: at(`2026-11-${d}T05:00:00.000Z`),
    scheduledAt: at(`2026-11-${d}T08:00:00.000Z`),
    scheduledFor: at(`2026-11-${next}T04:30:00.000Z`),
    inspectedAt: at(`2026-11-${next}T06:00:00.000Z`),
    approvedAt: at(`2026-11-${next}T10:00:00.000Z`),
  };
}

/**
 * Sample RFIs, in the order they are raised (lower layers first, as the
 * layer rule requires). Each reaches APPROVED.
 */
export const SAMPLE_RFIS = Object.freeze([
  {
    package: 'PKG-1',
    layer: 'EMBANKMENT',
    serial: 1,
    startM: 10000,
    endM: 11000,
    description: 'Embankment 10+000 to 11+000',
    contractor: 'conAlpha',
    engineer: 'eng1',
    inspectionNotes: 'Compaction tests passed at all locations.',
    ...approvedTimeline(2),
  },
  {
    package: 'PKG-1',
    layer: 'SUBGRADE',
    serial: 1,
    startM: 10000,
    endM: 11000,
    description: 'Subgrade 10+000 to 11+000',
    contractor: 'conAlpha',
    engineer: 'eng1',
    inspectionNotes: 'Levels and compaction within tolerance.',
    ...approvedTimeline(5),
  },
  {
    package: 'PKG-1',
    layer: 'GSB',
    serial: 1,
    startM: 10000,
    endM: 10500,
    description: 'GSB 10+000 to 10+500',
    contractor: 'conAlpha',
    engineer: 'eng2',
    inspectionNotes: 'Gradation and thickness verified.',
    ...approvedTimeline(9),
  },
  {
    package: 'PKG-1',
    layer: 'GSB',
    serial: 2,
    startM: 10700,
    endM: 11000,
    description: 'GSB 10+700 to 11+000',
    contractor: 'conAlpha',
    engineer: 'eng1',
    inspectionNotes: 'Gradation and thickness verified.',
    ...approvedTimeline(12),
  },
]);

// ---------------------------------------------------------------------------
// Demo data (seed({ demo: true }); the CLI and Docker Compose load it unless
// SEED_DEMO=false). It shows every feature with realistic history, while the
// panel scenario area of PKG-1 (10+000-11+000, WMM and above) stays untouched.
// ---------------------------------------------------------------------------

/** Fixed timeline of an RFI raised on `date` (YYYY-MM-DD) and inspected the next day. */
function timelineOn(date) {
  const day = new Date(`${date}T00:00:00.000Z`);
  const next = new Date(day.getTime() + 86_400_000).toISOString().slice(0, 10);
  return {
    createdAt: at(`${date}T04:30:00.000Z`),
    submittedAt: at(`${date}T05:00:00.000Z`),
    scheduledAt: at(`${date}T08:00:00.000Z`),
    scheduledFor: at(`${next}T04:30:00.000Z`),
    inspectedAt: at(`${next}T06:00:00.000Z`),
    approvedAt: at(`${next}T10:00:00.000Z`),
  };
}

const beta = (layer, serial, startM, endM, date, extra = {}) => ({
  package: 'PKG-2',
  layer,
  serial,
  startM,
  endM,
  description: `${layer} ${startM / 1000} km to ${endM / 1000} km`,
  contractor: 'conBeta',
  engineer: 'eng3',
  inspectionNotes: 'Inspected against the quality plan; all tests passed.',
  ...timelineOn(date),
  ...extra,
});

/**
 * Demo RFIs, lower layers first. `until` is the status the RFI is walked to
 * (APPROVED unless given).
 */
export const DEMO_RFIS = Object.freeze([
  // PKG-2, 5+000-6+000: the full stack, later hit by a failed GSB lab test
  beta('EMBANKMENT', 1, 5000, 6000, '2026-10-12'),
  beta('EMBANKMENT', 2, 6000, 8000, '2026-10-13'), // nothing built on it since: stuck
  beta('SUBGRADE', 1, 5000, 6000, '2026-10-16'),
  beta('GSB', 1, 5000, 6000, '2026-10-21'),
  beta('WMM', 1, 5000, 6000, '2026-10-26'),
  beta('DBM', 1, 5000, 5800, '2026-11-02'),
  beta('BC', 1, 5000, 5800, '2026-11-09', { until: 'SUBMITTED' }), // waiting, then at risk
  // PKG-1, away from the panel area: an RFI waiting for inspection
  {
    package: 'PKG-1',
    layer: 'EMBANKMENT',
    serial: 2,
    startM: 12000,
    endM: 12500,
    description: 'Embankment 12+000 to 12+500',
    contractor: 'conAlpha',
    engineer: 'eng2',
    inspectionNotes: '',
    ...timelineOn('2026-11-25'),
    until: 'SUBMITTED',
  },
]);

/** Demo revocations (Variant B), after the RFIs above. */
export const DEMO_REVOCATIONS = Object.freeze([
  {
    package: 'PKG-2',
    layer: 'GSB',
    serial: 1,
    startM: 5200,
    endM: 5400,
    engineer: 'eng3',
    at: at('2026-11-20T09:30:00.000Z'),
    reason: 'Core cutter density 91 % against 98 % required at 5+250 and 5+350',
    labTestRef: 'LAB/PKG-2/GSB/0117',
  },
]);

/** Demo monthly plans (incremental km per layer), uploaded by the project manager. */
const months = ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03'];
const planOf = (rows) =>
  rows.flatMap(([layer, kms]) =>
    kms.map((plannedKm, i) => ({ layer, month: months[i], plannedKm })),
  );

export const DEMO_PLANS = Object.freeze([
  {
    package: 'PKG-1',
    uploadedAt: at('2026-10-01T05:00:00.000Z'),
    entries: planOf([
      ['EMBANKMENT', [0.5, 1, 1.5, 1.5, 1.5, 1.5]],
      ['SUBGRADE', [0.25, 1, 1, 1.5, 1.5, 1.5]],
      ['GSB', [0, 0.75, 1, 1, 1.5, 1.5]],
      ['WMM', [0, 0.25, 0.75, 1, 1, 1.5]],
      ['DBM', [0, 0, 0.5, 0.75, 1, 1]],
      ['BC', [0, 0, 0, 0.5, 0.75, 1]],
    ]),
  },
  {
    package: 'PKG-2',
    uploadedAt: at('2026-10-01T05:00:00.000Z'),
    entries: planOf([
      ['EMBANKMENT', [3, 1, 1, 1, 1, 1]],
      ['SUBGRADE', [1, 1, 1, 1, 1, 1]],
      ['GSB', [1, 0.5, 1, 1, 1, 1]],
      ['WMM', [1, 0.5, 0.75, 1, 1, 1]],
      ['DBM', [0, 1, 0.5, 1, 1, 1]],
      ['BC', [0, 1, 0.5, 0.75, 1, 1]],
    ]),
  },
]);
