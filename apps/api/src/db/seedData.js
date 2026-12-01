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
