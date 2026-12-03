// Demo accounts of the seeded data (apps/api/src/db/seedData.js), shown on the
// landing and sign-in pages so evaluators can try every role.
//
// The password is a public demo credential, not a secret: the live demo
// (deployed seed) and a local `docker compose up` (development seed) use
// different ones, so the page shows the one that belongs to where it runs.
export const DEMO_ACCOUNTS = Object.freeze([
  {
    email: 'contractor.alpha@roadtrack.local',
    name: 'Arjun Contractor',
    role: 'Contractor',
    does: 'Raises RFIs on PKG-1, corrects rejected work, resubmits revisions',
  },
  {
    email: 'engineer1@roadtrack.local',
    name: 'Esha Engineer',
    role: 'Engineer (PKG-1, PKG-2)',
    does: 'Schedules, inspects, approves, rejects or approves part of a range',
  },
  {
    email: 'engineer3@roadtrack.local',
    name: 'Meera Engineer',
    role: 'Engineer (PKG-2)',
    does: 'Revokes an approval after a failed lab test (Variant B), resolves risk flags',
  },
  {
    email: 'pm@roadtrack.local',
    name: 'Prakash Manager',
    role: 'Project manager',
    does: 'Dashboard, planned vs actual, stuck stretches, strip view, audit trail',
  },
  {
    email: 'admin@roadtrack.local',
    name: 'Asha Admin',
    role: 'Administrator',
    does: 'Users, companies, projects, packages and the layer order',
  },
]);

export const LOCAL_DEMO_PASSWORD = 'roadtrack-dev-only';
export const LIVE_DEMO_PASSWORD = 'RoadTrack-gx2ed6zy';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The demo password for the environment this page is served from. */
export function demoPassword(hostname = globalThis.location?.hostname ?? 'localhost') {
  return LOCAL_HOSTS.has(hostname) ? LOCAL_DEMO_PASSWORD : LIVE_DEMO_PASSWORD;
}
