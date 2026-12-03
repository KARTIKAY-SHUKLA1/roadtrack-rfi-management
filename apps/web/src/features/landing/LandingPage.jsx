// Public landing page (/ for signed-out visitors): what RoadTrack is, the
// problem it solves, the six layers, the RFI workflow, progress monitoring,
// Variant B, and demo access. Signed-in users are sent to their role's home.
import { Link, Navigate } from 'react-router';
import { Logo } from '../../components/Logo.jsx';
import { Footer } from '../../components/HealthBadge.jsx';
import { buttonClass } from '../../components/Button.jsx';
import { STRIP_STATUS } from '@roadtrack/shared';
import { STRIP_STYLE } from '../../lib/statusColors.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { DEMO_ACCOUNTS, demoPassword } from '../auth/demoAccounts.js';

const S = STRIP_STATUS;

/** The panel scenario on PKG-1, 10+000 to 11+000, as the strip view paints it. */
const HERO_STRIP = [
  { layer: 'BC', segs: [[0, 1000, S.NOT_STARTED]] },
  { layer: 'DBM', segs: [[0, 1000, S.NOT_STARTED]] },
  {
    layer: 'WMM',
    segs: [
      [0, 300, S.APPROVED],
      [300, 500, S.REJECTED],
      [500, 1000, S.NOT_STARTED],
    ],
  },
  {
    layer: 'GSB',
    segs: [
      [0, 500, S.APPROVED],
      [500, 700, S.UNDER_INSPECTION],
      [700, 1000, S.APPROVED],
    ],
  },
  { layer: 'Subgrade', segs: [[0, 1000, S.APPROVED]] },
  { layer: 'Embankment', segs: [[0, 1000, S.APPROVED]] },
];

/** Variant B on PKG-2: Subgrade revoked on a stretch, every approval above at risk. */
const RISK_STRIP = [
  {
    layer: 'DBM',
    segs: [
      [0, 400, S.APPROVED],
      [400, 600, S.AT_RISK],
      [600, 1000, S.APPROVED],
    ],
  },
  {
    layer: 'WMM',
    segs: [
      [0, 400, S.APPROVED],
      [400, 600, S.AT_RISK],
      [600, 1000, S.APPROVED],
    ],
  },
  {
    layer: 'GSB',
    segs: [
      [0, 400, S.APPROVED],
      [400, 600, S.AT_RISK],
      [600, 1000, S.APPROVED],
    ],
  },
  {
    layer: 'Subgrade',
    segs: [
      [0, 400, S.APPROVED],
      [400, 600, S.REVOKED],
      [600, 1000, S.APPROVED],
    ],
  },
  { layer: 'Embankment', segs: [[0, 1000, S.APPROVED]] },
];

function MiniStrip({ rows, label, ticks, dark = false }) {
  const W = 1000;
  const rowH = 22;
  const gap = 6;
  const labelW = 92;
  const height = rows.length * (rowH + gap);
  return (
    <svg
      viewBox={`0 0 ${labelW + W / 2.5 + 26} ${height + 22}`}
      role="img"
      aria-label={label}
      className="w-full"
    >
      <defs>
        <pattern
          id="landing-hatch"
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width="3" height="6" fill="rgba(124,45,18,0.55)" />
        </pattern>
      </defs>
      {rows.map((row, i) => {
        const y = i * (rowH + gap);
        return (
          <g key={row.layer}>
            <text
              x={labelW - 10}
              y={y + rowH / 2 + 4}
              textAnchor="end"
              fontSize="11"
              fontWeight="600"
              fill={dark ? '#cbd5e1' : '#334155'}
            >
              {row.layer}
            </text>
            {row.segs.map(([from, to, status]) => {
              const style = STRIP_STYLE[status];
              const x = labelW + from / 2.5;
              const w = (to - from) / 2.5;
              return (
                <g key={from}>
                  <rect
                    x={x}
                    y={y}
                    width={w - 1}
                    height={rowH}
                    rx="3"
                    fill={status === S.NOT_STARTED ? (dark ? '#1e293b' : '#e2e8f0') : style.fill}
                  />
                  {status === S.AT_RISK && (
                    <rect
                      x={x}
                      y={y}
                      width={w - 1}
                      height={rowH}
                      rx="3"
                      fill="url(#landing-hatch)"
                    />
                  )}
                </g>
              );
            })}
          </g>
        );
      })}
      {ticks.map(([at, text]) => (
        <text
          key={text}
          x={labelW + at / 2.5}
          y={height + 14}
          textAnchor="middle"
          fontSize="10"
          fontFamily="ui-monospace, monospace"
          fill={dark ? '#94a3b8' : '#64748b'}
        >
          {text}
        </text>
      ))}
    </svg>
  );
}

function Legend({ statuses, dark = false }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {statuses.map((s) => (
        <li
          key={s}
          className={`flex items-center gap-1.5 ${dark ? 'text-slate-300' : 'text-slate-600'}`}
        >
          <span
            aria-hidden="true"
            className={`h-2.5 w-2.5 rounded-sm ${
              s === S.NOT_STARTED ? (dark ? 'bg-slate-700' : 'bg-slate-200') : STRIP_STYLE[s].swatch
            }`}
          />
          {STRIP_STYLE[s].label}
        </li>
      ))}
    </ul>
  );
}

function SectionHeading({ eyebrow, title, children, id }) {
  return (
    <div className="max-w-3xl">
      <p className="text-sm font-semibold uppercase tracking-wider text-sky-700">{eyebrow}</p>
      <h2 id={id} className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">
        {title}
      </h2>
      {children && <p className="mt-3 text-base leading-7 text-slate-600">{children}</p>}
    </div>
  );
}

const PROBLEMS = [
  {
    title: 'Progress reports that never match',
    text: 'Site progress is typed up separately from inspections, so the km reported and the km actually approved drift apart.',
  },
  {
    title: 'Layers built out of order',
    text: 'WMM laid where the GSB below was never approved over the whole stretch turns into costly rework and disputes.',
  },
  {
    title: 'Failures found after approval',
    text: 'A lab test fails on an approved stretch weeks later. Everything built on top of it is now in doubt, and nobody knows how much.',
  },
];

const LAYERS = [
  ['BC', 'Bituminous Concrete', 'Wearing course on top'],
  ['DBM', 'Dense Bituminous Macadam', 'Binder course'],
  ['WMM', 'Wet Mix Macadam', 'Base course'],
  ['GSB', 'Granular Sub-Base', 'Drainage and load spread'],
  ['Subgrade', 'Subgrade', 'Prepared, compacted soil'],
  ['Embankment', 'Embankment', 'Raised earthwork, bottom layer'],
];

const LAYER_COLORS = [
  'bg-slate-900',
  'bg-slate-700',
  'bg-slate-500',
  'bg-sky-700',
  'bg-sky-600',
  'bg-amber-600',
];

const FLOW = [
  ['Draft', 'Contractor'],
  ['Submitted', 'Contractor'],
  ['Scheduled', 'Engineer'],
  ['Inspected', 'Engineer'],
];

const OUTCOMES = [
  ['Approved', 'bg-green-100 text-green-800 ring-green-600/30'],
  ['Partly approved', 'bg-emerald-50 text-emerald-800 ring-emerald-600/30'],
  ['Rejected → revision /R1', 'bg-red-50 text-red-800 ring-red-600/30'],
];

const PROGRESS = [
  {
    title: 'Km done from approvals only',
    text: 'For each package and layer, the total length of approved stretches, overlaps counted once. At-risk approvals stop counting.',
  },
  {
    title: 'Strip view',
    text: 'Chainage across, layers down, coloured by status. Click a stretch to list its RFIs, or replay the strip as on any past date.',
  },
  {
    title: 'Planned against actual',
    text: 'The project manager uploads a monthly plan; the dashboard charts planned and actual cumulative km and how many days each layer is behind.',
  },
  {
    title: 'Stuck stretches',
    text: 'Layers approved over 30 days ago with nothing started above them, and RFIs waiting more than 48 hours for inspection.',
  },
];

const VARIANT_B = [
  ['Lab test fails', 'on an approved Subgrade stretch, e.g. density 93 % against 97 %.'],
  [
    'Preview the impact',
    'before anything is written: which approvals above go at risk, km before → after.',
  ],
  [
    'Revoke',
    'the stretch. The RFI becomes partly approved and a rework draft /R1 goes to the contractor.',
  ],
  [
    'Flag everything above',
    'every upper-layer approval on the stretch is flagged at risk; km done drops to match.',
  ],
  [
    'Rework and resolve',
    'once the layer below is re-approved, each flag is cleared, or revoked in turn.',
  ],
];

const ROLES = [
  {
    role: 'Contractors',
    points: [
      'Raise an RFI for a package, layer and chainage range',
      'Refusals name the exact missing stretch below',
      'Correct rejected work and resubmit as a revision',
    ],
  },
  {
    role: 'Engineers',
    points: [
      'Schedule, inspect, approve, reject or approve part',
      'Two engineers on one RFI: one wins, the other is told',
      'Revoke after a failed lab test, with an impact preview',
    ],
  },
  {
    role: 'Project managers',
    points: [
      'Certified km per layer, never typed by hand',
      'Planned vs actual, days behind, stuck stretches',
      'Full audit trail: who, what, old and new value, when',
    ],
  },
];

export function LandingPage() {
  const { user } = useAuth();
  if (user) return <Navigate to="/home" replace />;
  const password = demoPassword();

  return (
    <div className="flex min-h-full flex-col bg-white">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:shadow"
      >
        Skip to content
      </a>
      <header className="absolute inset-x-0 top-0 z-10">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Logo inverted />
          <nav aria-label="Sections" className="hidden items-center gap-6 text-sm md:flex">
            <a href="#workflow" className="text-slate-300 hover:text-white">
              Workflow
            </a>
            <a href="#progress" className="text-slate-300 hover:text-white">
              Progress
            </a>
            <a href="#variant-b" className="text-slate-300 hover:text-white">
              Revoked approvals
            </a>
            <a href="#demo" className="text-slate-300 hover:text-white">
              Demo access
            </a>
          </nav>
          <Link
            to="/login"
            className="rounded-md bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 hover:bg-sky-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            Sign in
          </Link>
        </div>
      </header>

      <main id="main" className="flex-1">
        {/* Hero */}
        <section
          aria-labelledby="hero-title"
          className="relative overflow-hidden bg-slate-950 pb-20 pt-28 sm:pt-32"
        >
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-[radial-gradient(60rem_30rem_at_80%_-10%,rgba(14,165,233,0.25),transparent)]"
          />
          <div className="relative mx-auto grid max-w-7xl items-center gap-12 px-4 sm:px-6 lg:grid-cols-2">
            <div>
              <p className="inline-flex items-center gap-2 rounded-full bg-sky-400/10 px-3 py-1 text-xs font-semibold text-sky-300 ring-1 ring-sky-400/30">
                RFI workflow · layer-wise progress · revoked approvals
              </p>
              <h1
                id="hero-title"
                className="mt-6 text-4xl font-semibold tracking-tight text-white sm:text-5xl"
              >
                Road progress you can certify, layer by layer.
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-8 text-slate-300">
                RoadTrack runs the Request-for-Inspection workflow of a road project. Approved RFIs
                are the only source of progress, the server enforces the order in which layers are
                built along the chainage, and a failed lab test takes progress back down with it.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link
                  to="/login"
                  className="rounded-md bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
                >
                  Sign in to the demo
                </Link>
                <a
                  href="#demo"
                  className="rounded-md px-5 py-2.5 text-sm font-semibold text-white ring-1 ring-white/25 hover:bg-white/10"
                >
                  See demo accounts
                </a>
              </div>
            </div>

            <div className="rounded-xl bg-slate-900/80 p-5 shadow-2xl ring-1 ring-white/10">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-white">PKG-1 · strip view</p>
                <p className="font-mono text-xs text-slate-400">10+000 → 11+000</p>
              </div>
              <div className="mt-4">
                <MiniStrip
                  rows={HERO_STRIP}
                  dark
                  label="Strip view of PKG-1 from 10+000 to 11+000: Embankment and Subgrade approved; GSB approved except 10+500 to 10+700, under inspection; WMM approved on 10+000 to 10+300, rejected on 10+300 to 10+500; DBM and BC not started."
                  ticks={[
                    [0, '10+000'],
                    [500, '10+500'],
                    [1000, '11+000'],
                  ]}
                />
              </div>
              <div className="mt-3">
                <Legend
                  dark
                  statuses={[S.APPROVED, S.UNDER_INSPECTION, S.REJECTED, S.NOT_STARTED]}
                />
              </div>
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg bg-red-500/10 p-3 ring-1 ring-red-400/30">
                  <p className="text-xs font-semibold uppercase tracking-wide text-red-300">
                    Refused by the server
                  </p>
                  <p className="mt-1 text-sm text-red-100">
                    WMM 10+000 to 11+000: GSB not approved on{' '}
                    <span className="font-mono">10+500 to 10+700</span>
                  </p>
                </div>
                <div className="rounded-lg bg-green-500/10 p-3 ring-1 ring-green-400/30">
                  <p className="text-xs font-semibold uppercase tracking-wide text-green-300">
                    Certified progress
                  </p>
                  <p className="mt-1 text-sm text-green-100">
                    WMM <span className="text-lg font-semibold text-white">0.3 km</span> done,
                    worked out from the part approval
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Problem */}
        <section aria-labelledby="problem-title" className="py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6">
            <SectionHeading
              id="problem-title"
              eyebrow="The problem"
              title="Inspections and progress live in different worlds"
            >
              On a highway package, a contractor asks an engineer to inspect finished work before
              the next layer starts. Today those requests, the approvals and the progress report are
              three separate records.
            </SectionHeading>
            <div className="mt-10 grid gap-6 md:grid-cols-3">
              {PROBLEMS.map((p) => (
                <div key={p.title} className="rounded-xl border border-slate-200 p-6">
                  <h3 className="font-semibold text-slate-900">{p.title}</h3>
                  <p className="mt-2 text-sm leading-6 text-slate-600">{p.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Layers */}
        <section aria-labelledby="layers-title" className="bg-slate-50 py-20">
          <div className="mx-auto grid max-w-7xl items-center gap-12 px-4 sm:px-6 lg:grid-cols-2">
            <div>
              <SectionHeading
                id="layers-title"
                eyebrow="Six layers"
                title="Built bottom to top, approved stretch by stretch"
              >
                A layer may start on a chainage range only when the layer below is approved over
                that whole range. RoadTrack checks this on the server for every RFI, and two open or
                approved RFIs for the same layer may never overlap.
              </SectionHeading>
              <p className="mt-6 text-sm text-slate-600">
                Chainage is the distance along the road, written km+m: each package runs{' '}
                <span className="font-mono">0+000</span> to{' '}
                <span className="font-mono">20+000</span>.
              </p>
            </div>
            <ol aria-label="Road layers, top to bottom" className="space-y-2">
              {LAYERS.map(([code, name, role], i) => (
                <li key={code} className="flex items-center gap-4">
                  <span
                    aria-hidden="true"
                    className={`h-9 rounded-md ${LAYER_COLORS[i]}`}
                    style={{ width: `${40 + i * 10}%` }}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-900">
                      {code}
                      {code !== name && (
                        <span className="font-normal text-slate-500"> · {name}</span>
                      )}
                    </span>
                    <span className="block text-xs text-slate-500">{role}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Workflow */}
        <section id="workflow" aria-labelledby="workflow-title" className="scroll-mt-4 py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6">
            <SectionHeading
              id="workflow-title"
              eyebrow="RFI workflow"
              title="A state machine on the server, not in the browser"
            >
              Only the transitions below are allowed, and only by the right role. Anything else is
              refused with the reason, whatever the client sends.
            </SectionHeading>
            <div className="mt-10 flex flex-col gap-3 lg:flex-row lg:items-stretch">
              {FLOW.map(([state, who], i) => (
                <div key={state} className="flex items-center gap-3 lg:flex-1">
                  <div className="flex-1 rounded-xl border border-slate-200 bg-white p-4">
                    <p className="text-xs font-medium text-slate-500">
                      {i + 1} · {who}
                    </p>
                    <p className="mt-1 font-semibold text-slate-900">{state}</p>
                  </div>
                  <span aria-hidden="true" className="text-slate-400">
                    →
                  </span>
                </div>
              ))}
              <div className="flex flex-col gap-2 lg:flex-1">
                {OUTCOMES.map(([label, cls]) => (
                  <span
                    key={label}
                    className={`rounded-lg px-3 py-2 text-sm font-semibold ring-1 ring-inset ${cls}`}
                  >
                    {label}
                  </span>
                ))}
              </div>
            </div>
            <dl className="mt-10 grid gap-6 md:grid-cols-3">
              <div>
                <dt className="font-semibold text-slate-900">Partial approval</dt>
                <dd className="mt-1 text-sm leading-6 text-slate-600">
                  Approve 10+000 to 10+300 and reject the rest: the RFI is split and the rejected
                  part becomes revision <span className="font-mono">PKG-1/WMM/0001/R1</span>.
                </dd>
              </div>
              <div>
                <dt className="font-semibold text-slate-900">Two engineers at once</dt>
                <dd className="mt-1 text-sm leading-6 text-slate-600">
                  If two engineers approve the same RFI at the same moment, exactly one succeeds and
                  the other sees who acted first.
                </dd>
              </div>
              <div>
                <dt className="font-semibold text-slate-900">Audit trail</dt>
                <dd className="mt-1 text-sm leading-6 text-slate-600">
                  Every change records who, what, old value, new value and when, in tables nobody
                  can edit or delete.
                </dd>
              </div>
            </dl>
          </div>
        </section>

        {/* Progress */}
        <section
          id="progress"
          aria-labelledby="progress-title"
          className="scroll-mt-4 bg-slate-50 py-20"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6">
            <SectionHeading
              id="progress-title"
              eyebrow="Layer-wise progress"
              title="Progress worked out, never typed up"
            >
              The dashboard reads approvals directly, so the progress report and the inspection
              record can no longer disagree.
            </SectionHeading>
            <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {PROGRESS.map((p) => (
                <div
                  key={p.title}
                  className="rounded-xl bg-white p-6 shadow-xs ring-1 ring-slate-200"
                >
                  <h3 className="font-semibold text-slate-900">{p.title}</h3>
                  <p className="mt-2 text-sm leading-6 text-slate-600">{p.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Variant B */}
        <section id="variant-b" aria-labelledby="variant-b-title" className="scroll-mt-4 py-20">
          <div className="mx-auto grid max-w-7xl items-start gap-12 px-4 sm:px-6 lg:grid-cols-2">
            <div>
              <SectionHeading
                id="variant-b-title"
                eyebrow="Variant B · revoked approval"
                title="When a lab test fails, progress drops to match"
              >
                An approval is not the end of the story. RoadTrack lets the engineer withdraw it on
                part of the range and follows the consequences all the way up.
              </SectionHeading>
              <ol className="mt-8 space-y-4">
                {VARIANT_B.map(([title, text], i) => (
                  <li key={title} className="flex gap-4">
                    <span className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">
                      {i + 1}
                    </span>
                    <p className="text-sm leading-6 text-slate-600">
                      <span className="font-semibold text-slate-900">{title}</span> {text}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
            <div className="rounded-xl border border-slate-200 p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-slate-900">PKG-2 after a revocation</p>
                <p className="font-mono text-xs text-slate-500">5+200 → 6+200</p>
              </div>
              <div className="mt-4">
                <MiniStrip
                  rows={RISK_STRIP}
                  label="Strip view after revoking Subgrade on 5+600 to 5+800: Subgrade revoked there, and GSB, WMM and DBM approvals above it at risk."
                  ticks={[
                    [0, '5+200'],
                    [400, '5+600'],
                    [600, '5+800'],
                    [1000, '6+200'],
                  ]}
                />
              </div>
              <div className="mt-3">
                <Legend statuses={[S.APPROVED, S.AT_RISK, S.REVOKED]} />
              </div>
              <div className="mt-5 grid grid-cols-3 gap-3 text-center">
                {[
                  ['Subgrade', '1.0', '0.8'],
                  ['GSB', '0.8', '0.6'],
                  ['WMM', '0.8', '0.6'],
                ].map(([layer, before, after]) => (
                  <div key={layer} className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
                    <p className="text-xs font-medium text-slate-500">{layer} km done</p>
                    <p className="mt-1 text-sm text-slate-900">
                      {before} → <span className="font-semibold text-orange-800">{after}</span>
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Roles */}
        <section aria-labelledby="roles-title" className="bg-slate-950 py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6">
            <p className="text-sm font-semibold uppercase tracking-wider text-sky-300">
              For everyone on the package
            </p>
            <h2 id="roles-title" className="mt-2 text-3xl font-semibold tracking-tight text-white">
              One record, three ways to use it
            </h2>
            <div className="mt-10 grid gap-6 md:grid-cols-3">
              {ROLES.map((r) => (
                <div key={r.role} className="rounded-xl bg-white/5 p-6 ring-1 ring-white/10">
                  <h3 className="font-semibold text-white">{r.role}</h3>
                  <ul className="mt-4 space-y-2">
                    {r.points.map((p) => (
                      <li key={p} className="flex gap-2 text-sm leading-6 text-slate-300">
                        <span aria-hidden="true" className="text-sky-400">
                          ✓
                        </span>
                        {p}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Demo access */}
        <section id="demo" aria-labelledby="demo-title" className="scroll-mt-4 py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6">
            <SectionHeading
              id="demo-title"
              eyebrow="Demo access"
              title="Try every role on realistic data"
            >
              The demo is loaded with two 20 km packages: PKG-1 is set up for the panel scenario,
              and PKG-2 carries a revoked Subgrade stretch with at-risk layers above it.
            </SectionHeading>
            <div className="mt-8 overflow-hidden rounded-xl border border-slate-200">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3">
                <p className="text-sm text-slate-700">
                  Password for every account:{' '}
                  <code className="rounded bg-white px-2 py-0.5 font-mono text-sm font-semibold text-slate-900 ring-1 ring-slate-200">
                    {password}
                  </code>
                </p>
                <p className="text-xs text-slate-500">
                  Shared demo data: changes made by other visitors are visible.
                </p>
              </div>
              <ul className="divide-y divide-slate-200">
                {DEMO_ACCOUNTS.map((a) => (
                  <li
                    key={a.email}
                    className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">
                        {a.role} <span className="font-normal text-slate-500">· {a.name}</span>
                      </p>
                      <p className="font-mono text-xs text-slate-600">{a.email}</p>
                      <p className="mt-1 text-sm text-slate-600">{a.does}</p>
                    </div>
                    <Link
                      to="/login"
                      state={{ demoEmail: a.email }}
                      className={buttonClass('secondary', 'shrink-0')}
                      aria-label={`Sign in as ${a.name.split(' ')[0]} (${a.role})`}
                    >
                      Sign in as {a.name.split(' ')[0]}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
