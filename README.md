# RoadTrack

**RFI workflow with layer-wise progress monitoring** for road construction. Rodic Full Stack Developer case study, Assignment 4, **Variant B: Revoked approval**.

Approved RFIs are the only source of progress. The server enforces the order in which road layers are built along the chainage, and a dashboard compares planned with actual progress for each package. When a lab test fails after approval (Variant B), the engineer revokes the approval: every layer built on top is flagged **at risk**, and progress drops to match.

![RoadTrack landing page](docs/screenshots/00-landing.png)

| | |
|---|---|
| **Live demo** | **https://roadtrack-rfi-management.vercel.app** (web on Vercel, API on Render, PostgreSQL 17 on Neon). The free API sleeps when idle, so the first request can take about a minute. |
| **Live sign-in** | Any [demo account](#demo-accounts) with password **`RoadTrack-gx2ed6zy`**, or one click under *Demo accounts* on the sign-in page |
| **Run it locally** | `docker compose up --build`, then open http://localhost:8080; local password `roadtrack-dev-only` ([Getting started](#getting-started)) |
| **Status** | All milestones M0–M10 complete and deployed; 2,991 automated tests pass ([results](#test-results)) |
| **Docs** | [Architecture](docs/ARCHITECTURE.md) · [Requirements compliance](docs/REQUIREMENTS.md) · [Decisions](docs/DECISIONS.md) · [Demo script](docs/DEMO.md) · [Deployment](docs/DEPLOYMENT.md) · [Slides](docs/RoadTrack-presentation.pptx) |

---

## Contents

1. [The problem](#the-problem)
2. [Features and roles](#features-and-roles)
3. [The RFI workflow](#the-rfi-workflow)
4. [Variant B: revoked approval](#variant-b-revoked-approval)
5. [Screenshots](#screenshots)
6. [Architecture](#architecture)
7. [Technology and why](#technology-and-why)
8. [Data model](#data-model)
9. [Business rules](#business-rules)
10. [API overview](#api-overview)
11. [Security](#security)
12. [Demo accounts](#demo-accounts)
13. [Getting started](#getting-started)
14. [Testing](#testing)
15. [Assumptions and decisions](#assumptions-and-decisions)
16. [Deployment](#deployment)
17. [Limitations and future work](#limitations-and-future-work)
18. [Repository layout](#repository-layout)

---

## The problem

A road is built in layers, bottom to top: **Embankment → Subgrade → GSB → WMM → DBM → BC**. A layer may start on a stretch only after the layer below is approved over that whole stretch. Contractors raise a **Request for Inspection (RFI)** for one layer on a chainage range, such as `12+000` to `12+500`; an engineer inspects it and approves it, rejects it, or approves part of it.

Today progress reports are typed up separately and never match the approved RFIs. RoadTrack works progress out **from approvals only**, enforces the layer order **on the server**, and shows which stretches are stuck.

## Features and roles

| Role | What they do in RoadTrack |
|---|---|
| **Contractor** | Raises an RFI for a package, layer and chainage range; edits and submits drafts; corrects rejected work as a revision (`PKG-1/GSB/0042/R1`); sees only their company's packages |
| **Engineer** | Schedules, records inspections, approves, rejects or **approves part** of the range; **revokes** an approval after a failed lab test, with an impact preview; clears or revokes at-risk flags; acts only on assigned packages |
| **Project manager** | Uploads the monthly plan; watches the dashboard: km done per layer, planned vs actual with days behind, stuck stretches, RFIs waiting over 48 h; the strip view with history replay; the audit trail |
| **Admin** | Sets up users, contractor companies, projects, 20 km packages (`0+000` to `20+000`), engineer assignments and the layer order (frozen once RFIs exist) |

Highlights:
- **Server-side state machine.** Only the listed transitions, only by the right role; anything else is refused with the reason, whatever the UI sends.
- **Layer rule along the chainage.** The error names the missing stretches: *"GSB not approved on 10+500 to 10+700"*.
- **Partial approval** splits the RFI; the rejected part becomes a new revision.
- **Progress from approvals**, with overlaps counted once; a **strip view** (chainage across, layers down) coloured by status, where clicking a stretch lists its RFIs.
- **Planned vs actual** cumulative km per layer, and how many days each layer is behind.
- **Stuck stretches** (approved over 30 days ago, next layer not started) and **RFIs waiting over 48 hours** for inspection.
- **Two engineers at once:** exactly one succeeds; the other sees *"Someone else acted on this RFI first. Already approved by Esha Engineer at 00:33 IST."*
- **Audit trail** of every change (who, what, old value, new value, when), and **km done as of any past date** (a stretch goal).

## The RFI workflow

```
DRAFT ──submit──► SUBMITTED ──schedule──► SCHEDULED ──inspect──► INSPECTED ──┬─approve──────► APPROVED
  ▲                                                                           ├─partial-approve► PARTLY_APPROVED ─► leftover revision(s) /R1, /R2 (DRAFT)
  └──────────── revise (new revision /Rn) ◄── REJECTED ◄──────reject──────────┘
APPROVED / PARTLY_APPROVED ──revoke (Variant B)──► PARTLY_APPROVED or REVOKED  + rework draft
```

- Contractors create, edit and submit; engineers assigned to the package schedule, inspect and decide.
- The range is frozen once submitted. A rejected RFI is corrected as a **revision of the same number**.
- A partial approval approves one contiguous part (prefix, suffix or middle). Each leftover piece becomes a revision (a middle approval leaves two).
- Every command carries `expectedVersion`, so a decision made on a stale screen is refused with a clear message.

## Variant B: revoked approval

> *"A lab test fails on an approved stretch, and the engineer revokes the approval. Every upper-layer RFI on that stretch is flagged 'at risk', and progress drops to match."*

1. **Preview first.** On an approved RFI the engineer enters the failed range, the reason and the **lab test reference**, and sees the impact before anything is written: the RFI's new status, the rework draft, every approval above that becomes at risk, affected drafts, and km done per layer before and after.
2. **Revoke.** The revocation is a new, permanent fact; the original approval is never edited. The RFI becomes PARTLY_APPROVED (or REVOKED if nothing is left), and a **rework draft** for exactly the revoked range goes to the contractor.
3. **At risk.** Every live RFI on **every layer above** that stretch gets a risk flag (one per contiguous piece). At-risk metres no longer count as km done, cannot be approved, and nothing new can be submitted on them.
4. **Resolve.** Once the layer below is re-approved, an engineer **clears** the flag with a note (allowed only then), or **revokes** the upper approval too, which cascades further up. Flags on work that is replaced end automatically (superseded).
5. **History.** Every figure can be recomputed as of any past moment. The strip view and dashboard replay the state before the revocation.

Progress is `certified = approved − revoked − at risk`, worked out as a union of ranges and measured once. The database refuses any commit that would leave certified work on uncertified ground (invariants I-Foundation and I-Stack). Details: [ARCHITECTURE §11](docs/ARCHITECTURE.md#11-variant-b-revocation-and-the-at-risk-cascade).

## Screenshots

All screenshots were taken in Chromium on the live deployment, using the seeded demo data.

![Project manager dashboard](docs/screenshots/02-pm-dashboard.png)

| | |
|---|---|
| **Sign in** with one-click demo accounts<br>![Sign in](docs/screenshots/01-login.png) | **Strip view**: chainage across, layers down; revoked GSB (dark red) and at-risk layers above (hatched)<br>![Strip view](docs/screenshots/03-strip-view.png) |
| **RFI detail**: engineer actions, status history, risk flag and audit trail<br>![RFI detail](docs/screenshots/04-rfi-detail-inspection.png) | **Variant B impact preview** before confirming a revocation<br>![Revocation preview](docs/screenshots/05-variant-b-revocation-preview.png) |
| **Risk flags** with clear and revoke actions<br>![Risk flags](docs/screenshots/06-risk-flags.png) | **Audit history**: who, what, old, new, when<br>![Audit](docs/screenshots/07-audit-history.png) |
| **Admin setup**: users and roles<br>![Admin](docs/screenshots/08-admin-setup.png) | **History replay**: the strip as it stood before the revocation<br>![History](docs/screenshots/03b-strip-history.png) |

Above: the project manager's dashboard for PKG-2 after the seeded revocation: km done per layer, planned vs actual, stuck stretches and RFIs waiting over 48 h. A phone-width view: [`09-mobile-strip.png`](docs/screenshots/09-mobile-strip.png).

---

## Architecture

```
                 ┌──────────────── single origin (nginx :8080) ─────────────────┐
 Browser ───────►│ /          → React SPA (static files)                         │
                 │ /api/v1/*  → reverse proxy → Express API (Node 22)            │
                 └───────────────────────────────┬───────────────────────────────┘
 API layers:                                     ▼
   routes → middleware [request id · helmet · origin check · JSON-only · session · CSRF]
          → services   [runPackageCommand (package advisory lock) · runSnapshotRead · audit]
          → domain     [PURE functions: chainage · intervals · state machine · layer rules
                        · coverage · revisions · Variant B cascade · invariants · strip paint]
          → Prisma 7 (@prisma/adapter-pg)
                                                 ▼
          PostgreSQL 17  [exclusion constraints · range triggers · deferred invariant checks
                          · append-only facts and audit · least-privilege app role]
```

- **Pure domain core.** The hard rules are plain functions with no database, clock or HTTP, tested in milliseconds with table-driven and property-based tests.
- **Progress is never stored.** It is derived from approval, revocation and risk-flag facts, so it cannot drift from the approvals. The same formulas exist in SQL and are cross-checked against the domain.
- **Defence in depth.** The application checks first and returns a precise message; PostgreSQL enforces the same invariants (DB1–DB19) so that even a bug cannot store invalid data.
- **One lock per package.** Every write runs under the package's advisory lock with optimistic versions, so two engineers can never both succeed. Reports read one consistent snapshot.
- **Single origin.** nginx serves the SPA and proxies the API, so cookies are first-party and no CORS is needed.

**Hosted**, the same single-origin design with Vercel in place of nginx:

```
Browser ──► Vercel (roadtrack-rfi-management.vercel.app)
              /          → React SPA (static files on the CDN)
              /api/v1/*  → rewrite ──► Render: Express API (Node 22) ──► Neon: PostgreSQL 17 (Singapore)
                                        connects as the least-privilege roadtrack_app role
```

Full design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Technology and why

| Area | Choice | Why |
|---|---|---|
| Database | **PostgreSQL 17** | Range types, GiST exclusion constraints, multiranges, advisory locks and triggers map directly onto chainage overlaps, concurrency and immutable history |
| ORM | **Prisma 7.10.1** + hand-written SQL migrations | Type-safe queries and versioned migrations; raw SQL exactly where Prisma stops (constraints, triggers, locks); drift checked in CI |
| API | **Node.js 22, Express 5, Zod 4**, pino, helmet | Small and well understood; one validation language shared with the client |
| Web | **React 19, Vite 8, Tailwind CSS 4**, React Router 7, TanStack Query 5 | Fast feedback; server state with invalidation and refetch after a conflict; hand-written SVG charts and strip view, each with a table alternative |
| Shared | `packages/shared` | Client and server parse `10+500` identically and share enums and schemas |
| Tests | **Vitest**, fast-check, Supertest, Testing Library, Playwright + axe (review) | ESM-native, one runner everywhere; property tests against independent per-metre models |
| Delivery | **Docker Compose**, GitHub Actions | One-command start; the same stack in CI |

A **modular monolith**: one bounded context with strong transactional needs, where splitting into services would only add distributed-consistency risk.

## Data model

| Table | Holds |
|---|---|
| `company`, `project`, `package`, `package_engineer`, `layer`, `app_user` | Reference data: contractor companies, 20 km packages, engineer assignments, the global layer order, users and roles |
| `rfi` | One row per RFI revision: package, layer, `start_m`/`end_m` (integer metres, half-open), status, version, actors and timestamps; the number `PKG-1/GSB/0042/R1` is derived |
| `rfi_counter` | Race-free serial numbers per package and layer |
| `approval_segment` | **Fact**: this stretch of this layer was approved at time T by engineer U |
| `revocation` | **Fact**: this part of that approval was revoked, with reason and lab test reference |
| `risk_flag` | An upper-layer RFI piece at risk because something below was revoked; resolution (CLEARED / REVOKED / SUPERSEDED) is write-once |
| `rfi_status_history` | Every status change, written by trigger |
| `plan`, `plan_entry` | Versioned monthly plan: planned km per layer per month |
| `audit_log` | Every change: who, role, what, old value, new value, reason, request id, when |

Facts, history and audit are **append-only** (enforced by triggers and grants). Chainage ranges are stored as integer metres with a generated `int4range` for exclusion constraints. Full schema and the 19 database rules: [ARCHITECTURE §5](docs/ARCHITECTURE.md#5-data-model).

## Business rules

The definitive list (BR-01 to BR-63) is in [ARCHITECTURE §21](docs/ARCHITECTURE.md#21-business-rules-definitive). The core ones:

- **Chainage.** Integer metres, shown as `km+mmm`; ranges are half-open, so `10+000–10+500` and `10+500–11+000` touch but do not overlap. Every package covers exactly `0+000` to `20+000`.
- **Layer rule.** Submit, approve and partial approve need the layer below **certified** over the whole range; the error names each missing stretch. Embankment has no prerequisite.
- **No overlap.** Open (submitted, scheduled, inspected) or approved RFIs on one layer never overlap. Drafts reserve nothing; revoked metres become free again.
- **Reasons.** Rejection and partial approval need a reason; revocation needs a reason and a lab test reference.
- **Progress.** km done = certified length, counted once; approved and at-risk km are shown beside it.
- **Stuck.** A layer approved over 30 days ago with the next layer not started (rejected RFIs do not count as started); submitted or scheduled RFIs not inspected within 48 hours.
- **Days behind.** How many days ago the plan reached today's actual km (months in IST, linear within a month).
- **Concurrency.** Writes wait at most 5 s for the package lock (then 503 `BUSY_RETRY`); a stale version gets 409 `STALE_RFI` with who acted and when.

## API overview

All endpoints are under `/api/v1`. Errors use one envelope: `{ "error": { "code", "message", "details" } }`.

```
GET  /health
GET  /auth/csrf · POST /auth/login · POST /auth/logout · GET /auth/me
GET  /packages · GET /packages/:id · GET /layers
GET  /rfis?packageId&layerId&status&from&to · GET /rfis/:id          (allowedActions, revisions, timeline)
POST /rfis · PATCH /rfis/:id                                           (drafts only)
POST /rfis/:id/{submit|schedule|inspect|approve|reject|partial-approve|revise|revoke}
GET  /rfis/:id/revocation-impact?from&to                               (Variant B preview, writes nothing)
GET  /risk-flags · POST /risk-flags/:id/{clear|revoke}
GET  /packages/:id/{progress|strip|planned-vs-actual|stuck}?asOf=      (as of any past time)
GET|POST /packages/:id/plans
GET  /audit
     /admin/{users,companies,projects,packages,layers} · PUT /admin/layers/order · PUT /admin/packages/:id/engineers
```

Status codes: 400 validation, 401 not signed in, 403 role, origin or CSRF, 404 not found **or out of scope**, 409 transition, stale version or overlap, 422 business rule (layer not certified, at risk, outside the package), 429 rate limit, 503 busy. The full table is in [ARCHITECTURE §16](docs/ARCHITECTURE.md#16-api-design-apiv1).

## Security

- **Sessions.** Signing in issues an HS256 JWT in an HttpOnly, SameSite=Strict cookie (`__Host-` prefixed and Secure in production). Every request re-checks the user, so logout, deactivation or a role change take effect at once.
- **Write protection.** Every write must come from an allowed `Origin`, carry a JSON body and a signed double-submit `X-CSRF-Token` bound to the session.
- **Login hardening.** bcrypt passwords; failed attempts rate-limited per IP and per e-mail; sign-in and sign-out written to the audit log.
- **Authorisation.** Role and package scope are checked on the server for every request. Contractors see only their company's packages, engineers act only on assigned ones, and out-of-scope resources answer 404.
- **Input.** Strict Zod schemas: clients can never set status, version or actors. Bodies are limited to 100 kB.
- **Database.** The API connects as a least-privilege role that cannot update or delete facts, history or audit rows.
- **Configuration.** The API refuses to start in production with a default, short or low-variety `JWT_SECRET`, or with non-https origins. Headers come from helmet; responses with personal data are `no-store`.

Details: [ARCHITECTURE §15](docs/ARCHITECTURE.md#15-security).

---

## Demo accounts

Seven seeded users cover every role. The password depends on where you sign in:

| Where | Password |
|---|---|
| Live demo, https://roadtrack-rfi-management.vercel.app | `RoadTrack-gx2ed6zy` |
| Local (`docker compose up`, or the dev servers) | `roadtrack-dev-only`, or your `SEED_USER_PASSWORD` |

| E-mail | Role | Good for |
|---|---|---|
| `contractor.alpha@roadtrack.local` (Arjun) | Contractor, PKG-1 | Raising RFIs, the layer-rule refusal, revisions |
| `contractor.beta@roadtrack.local` (Bina) | Contractor, PKG-2 | Resubmitting Variant B rework |
| `engineer1@roadtrack.local` (Esha) | Engineer, PKG-1 and PKG-2 | Scheduling, inspecting, approving, rejecting, partial approval |
| `engineer2@roadtrack.local` (Ravi) | Engineer, PKG-1 | The second engineer in the simultaneous-approval test |
| `engineer3@roadtrack.local` (Meera) | Engineer, PKG-2 | Variant B: revoking an approval, clearing at-risk flags |
| `pm@roadtrack.local` (Prakash) | Project manager | Dashboard, strip view, history, monthly plan, audit |
| `admin@roadtrack.local` (Asha) | Admin | Users, companies, projects, packages, layer order |

These are public demo credentials, not secrets. Every visitor shares the live data, which is reset to the seed from time to time ([DEPLOYMENT.md](docs/DEPLOYMENT.md#notes)).

## Getting started

### Prerequisites
- **Docker** with Docker Compose v2, to run the whole stack.
- **Node.js 22.13+** and npm, for local development and tests (`.nvmrc` pins major version 22).

### Run the stack (one command)

```bash
docker compose up --build
```

Open **http://localhost:8080**. Health: http://localhost:8080/api/v1/health returns `{"status":"ok","db":"ok",…}`.

Startup order: `db` (healthy) → `migrate` (applies the migrations as the schema owner, then the idempotent seed as the application role; exits 0) → `api` → `web`. If a migration or the seed fails, the stack does not start. Stop with `Ctrl+C` or `docker compose down`; wipe the database with `docker compose down -v`.

### Sample data (loaded automatically)

**Users** (password `roadtrack-dev-only`, or your `SEED_USER_PASSWORD`; see [Demo accounts](#demo-accounts)):

| E-mail | Role | Scope |
|---|---|---|
| `admin@roadtrack.local` | Admin | everything |
| `pm@roadtrack.local` | Project manager | both packages |
| `engineer1@roadtrack.local` (Esha), `engineer2@roadtrack.local` (Ravi) | Engineer | PKG-1 (Esha also PKG-2) |
| `engineer3@roadtrack.local` (Meera) | Engineer | PKG-2 |
| `contractor.alpha@roadtrack.local` | Contractor | PKG-1 |
| `contractor.beta@roadtrack.local` | Contractor | PKG-2 |

**Data:**
- **PKG-1: the panel scenario's starting point.** Embankment and Subgrade approved on 10+000–11+000; GSB approved on 10+000–10+500 and 10+700–11+000; WMM and above untouched. An Embankment RFI on 12+000–12+500 waits for inspection.
- **PKG-2: the Variant B story** (`SEED_DEMO=true`, the default). A full layer stack on 5+000–6+000; a failed GSB lab test revoked 5+200–5+400, so WMM, DBM and BC are at risk there and a GSB rework draft exists; BC waits over 48 hours for inspection; Embankment 6+000–8+000 is a stuck stretch.
- **Monthly plans** for both packages (October 2026 to March 2027).

Set `SEED_DEMO=false` for the panel baseline only. The seed is idempotent and refuses to run when `NODE_ENV=production`.

### Try the panel scenario

1. As `contractor.alpha@…`, raise **WMM 10+000 to 11+000** on PKG-1 and press *Save & submit*: refused with *"GSB not approved on 10+500 to 10+700"*.
2. Open the saved draft, change *To* to **10+500**, and submit.
3. As `engineer1@…`, schedule, record the inspection, then *Approve part* **10+000 to 10+300**. As `pm@…`, the dashboard for PKG-1 shows **WMM 0.3 km**.
4. Open one inspected RFI as `engineer1@…` and `engineer2@…` in two browsers and press *Approve* in both: one succeeds, the other sees who approved it and when.

The full scripted walkthrough, including Variant B, is in [`docs/DEMO.md`](docs/DEMO.md).

### Environment variables

All are documented in [`.env.example`](.env.example). Compose has development-only defaults, so it starts without a `.env`; never use them in production.

| Variable | Used by | Purpose |
|---|---|---|
| `POSTGRES_USER`, `POSTGRES_PASSWORD` | Compose | Database owner (runs migrations) |
| `APP_DB_PASSWORD` | Compose | Password of the least-privilege `roadtrack_app` role |
| `SEED_USER_PASSWORD`, `SEED_DEMO` | seed | Demo users' password; load the demo story (default `true`) |
| `JWT_SECRET` | API | Session signing key, at least 32 bytes; refused in production if weak or a default |
| `ALLOWED_ORIGINS` | API | Origins allowed to send writes (https only in production) |
| `TRUST_PROXY` | API | Proxies trusted for the client IP (default: the nginx hop; e.g. `2` behind Vercel → Render) |
| `DATABASE_URL`, `PORT`, `LOG_LEVEL`, `NODE_ENV` | API | Connection, port, logging, mode |
| `SEED_DATABASE_URL` | seed | Optional separate connection for the seed |
| `TEST_DATABASE_URL` | tests | Enables the PostgreSQL integration suites |
| `WEB_PORT`, `VITE_API_PROXY_TARGET` | web | Host port; API target for the Vite dev server |

### Local development (without Docker)

```bash
npm ci                                                   # install all workspaces
npm run db:generate -w @roadtrack/api                    # generate the Prisma client
DATABASE_URL=postgresql://<owner>@localhost:5432/roadtrack npm run db:setup -w @roadtrack/api   # migrate + seed
DATABASE_URL=postgresql://… JWT_SECRET=<32+ random bytes> npm run dev -w @roadtrack/api        # API on :4000
npm run dev -w @roadtrack/web                            # web on :5173, proxies /api to the API
```

---

## Testing

| Command | What it runs |
|---|---|
| `npm run check` | ESLint + Prettier + all unit tests + web build |
| `npm test` | Unit tests of every workspace (shared, api, web) |
| `npm run test:coverage` | Shared and API unit tests **with the coverage gate** |
| `npm run test:integration` | API and database integration suites against PostgreSQL 17 (needs `TEST_DATABASE_URL` for a role that may create databases) |
| `npm run db:migrate` / `db:drift` / `db:seed` (`-w @roadtrack/api`) | Apply migrations / fail on schema drift / idempotent seed |

**What is tested:**
- **Domain** (unit and property tests): chainage and interval maths (gaps, overlaps, touching, nesting); the state machine for every status × action × role; layer and overlap rules with exact messages; partial approval splits (prefix, suffix, middle); the Variant B cascade, flag guards and invariants under random histories; strip painting.
- **Database:** every rule DB1–DB19 accepts the valid case and refuses the invalid one with the exact SQLSTATE; grants; concurrency; the seed run twice; SQL formulas cross-checked against the domain.
- **API:** every command with role, scope, status and stale-version refusals; the **panel scenario** end to end; the **full Variant B walkthrough** (revoke → flags → km drop → resolve → recovery, and as-of history) over HTTP; reports; admin; security (cookies, CSRF, origins, JWT tampering, rate limits).
- **Web:** Testing Library suites for every screen against a fake server.
- **Real browser** ([`tools/demo`](tools/demo)): Chromium + axe WCAG 2.1 AA scan of every screen, keyboard-only sign-in, a phone-width check, and the recorded demo. Both scripts run against the local stack or the live deployment.

### Test results

Measured on 2026-12-03 at the final submission verification (Node 22.18, PostgreSQL 17.12). Every command exited 0.

| Suite | Files | Tests | Result |
|---|---:|---:|---|
| Shared unit (with coverage) | 7 | 291 | pass |
| API unit (with coverage) | 38 | 1,588 | pass |
| Web unit | 12 | 65 | pass |
| API + PostgreSQL integration | 39 | 1,047 | pass |
| **Total** | **96** | **2,991** | **pass** |

**Domain coverage gate** (`apps/api/src/domain`, `packages/shared/src`; no exclusions):

| Metric | Required | API domain | Shared |
|---|---:|---:|---:|
| Statements | 100% | 100% (812/812) | 100% (137/137) |
| Lines | 100% | 100% (676/676) | 100% (126/126) |
| Functions | 100% | 100% (184/184) | 100% (28/28) |
| Branches | 95% | 99.65% (572/574) | 100% (60/60) |

The two uncovered branches are unreachable defensive tie-breakers ([DEC-08](docs/DECISIONS.md#dec-08--coverage-gate-thresholds-and-scope)).

**Also verified:**
- **Database.** Migrations on a fresh database; `db:drift` reports *No difference detected*. The seed run twice: the first creates 12 RFIs, 1 revocation and 2 plans; the second creates nothing.
- **Real-browser review on the live site.** 20 screens across all roles, including the landing page: 0 axe violations after the fix in `e461190`, no horizontal scroll at 390 px, keyboard-only sign-in works. The only console entry is the expected 401 from the signed-out session check.
- **Recorded run on the live site.** The panel scenario, Variant B and its resolution pass in Chromium against https://roadtrack-rfi-management.vercel.app ([DEMO.md](docs/DEMO.md)).
- **Production.** All seven accounts sign in through Vercel; cookies are `__Host-`, Secure, HttpOnly and SameSite=Strict; a foreign `Origin` is refused with 403; the API connects as `roadtrack_app`, which has no owner, superuser or role-membership privileges.
- **CI.** GitHub Actions runs lint, format, coverage, web tests and the build; then migrations, drift, seed ×2 and the integration suites on PostgreSQL 17; then a `docker compose up --wait` smoke test from a clean volume. Docker is not available on the machine used for the final run, so Compose is verified by that CI job.

## Assumptions and decisions

Where the brief was open, RoadTrack makes a choice and records it ([ARCHITECTURE §22](docs/ARCHITECTURE.md#22-assumptions-and-deliberate-deviations-from-the-pdf), [DECISIONS.md](docs/DECISIONS.md), DEC-01 to DEC-41). The main ones:

- **Revoke is an extra transition** (APPROVED / PARTLY_APPROVED → PARTLY_APPROVED / REVOKED), as Variant B requires.
- **"Approved below" means certified** (approved minus at risk). This is identical to the brief until a revocation happens.
- **km done is certified km;** approved and at-risk km are shown beside it, so "progress drops to match".
- **Only live RFIs are flagged.** Drafts are listed in the impact preview and re-checked when submitted.
- **The strip view adds two colours,** REVOKED and AT_RISK, to the brief's four statuses.
- **A middle partial approval leaves two revisions,** because two disjoint pieces cannot be one RFI.
- **Inspection timing.** Any engineer assigned to the package may act. The scheduled time is recorded but not enforced.
- **Configuration.** The layer order is global and frozen once RFIs exist. Times are stored in UTC and shown in IST.
- **Development clock.** A development-only clock offset demonstrates the 30-day and 48-hour rules; it cannot be enabled in production.

## Deployment

**Live at https://roadtrack-rfi-management.vercel.app**, on free tiers:

| Part | Service | Notes |
|---|---|---|
| Web | Vercel | Builds `apps/web` from [`vercel.json`](vercel.json) and rewrites `/api/*` to Render, so cookies stay first-party (`__Host-`, Secure, SameSite=Strict) and no CORS is needed |
| API | Render (Node 22 web service) | `NODE_ENV=production`, a random `JWT_SECRET`, `ALLOWED_ORIGINS` set to the Vercel origin, `TRUST_PROXY=2`; sleeps after 15 idle minutes |
| Database | Neon PostgreSQL 17 (Singapore) | Migrations run as the owner; the API and the seed connect as the least-privilege `roadtrack_app` role, never as the owner |

Secrets are kept only in the Render dashboard and in a private file outside the repository. Setup steps, the smoke test and how to reset the demo data: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md). Locally, `docker compose up` runs the same stack (above).

## Limitations and future work

- **Stretch goals not built:** the weekly progress PDF and the strip PNG export. km done as of any past date is built.
- **One API instance.** The login rate limiter is in memory; scaling out needs a shared store (for example Redis).
- **No attachments.** Photos and lab reports are referenced by a text reference, not uploaded.
- **Global layer order** for all packages. Per-package layer sets would need a schema change.
- **Notifications** (e-mail or push for new RFIs, flags or 48-hour waits) are not included.
- **Free hosting.** The API sleeps after 15 idle minutes (the next request then takes about a minute), and every visitor shares the live demo data until it is reset.
- **Future scope:** the weekly PDF report and strip export, lab-report attachments, per-package layer sets, notifications, and a shared rate-limit store for more than one API instance.

## Repository layout

```
apps/api           Express API: src/domain (pure rules), src/rfi (RFI, Variant B, reports),
                   src/auth + src/middleware (security), src/admin, src/routes,
                   prisma/ (schema, SQL migrations), src/db (transactions, errors, audit, seed)
apps/web           React SPA: src/features (auth, rfis, admin, dashboard, strip, flags, audit,
                   reports), src/components, src/lib (API client, formatting)
packages/shared    Shared by API and web: chainage, interval maths, enums, Zod schemas
docker/            Database first-run init (application role, test database)
docs/              ARCHITECTURE, REQUIREMENTS (compliance), DECISIONS, DEMO, DEPLOYMENT,
                   screenshots/, RoadTrack-presentation.pptx
vercel.json        Vercel build and the /api rewrite to the Render API
tools/demo         Real-browser review and the recorded demo (Playwright; not part of the app)
.github/workflows  CI: lint, format, coverage, build, PostgreSQL integration, Compose smoke test
```

Engineering workflow (main-only, Conventional Commits, checks before every push): [ARCHITECTURE §20](docs/ARCHITECTURE.md#20-engineering-workflow).
