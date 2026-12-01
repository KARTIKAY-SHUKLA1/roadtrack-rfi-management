# RoadTrack

**RFI workflow with layer-wise progress monitoring** for road construction. Rodic Full Stack Developer case study, Assignment 4, **Variant B: Revoked approval**.

> **Status: M0 (foundation), M1 (pure domain logic), M2 (database) and M3 (authentication) are complete.**
> - The business rules run as tested domain functions.
> - PostgreSQL enforces them independently, with constraints and triggers.
> - The stack starts with migrations and sample data.
> - Users sign in through a secure cookie session protected against CSRF; access is scoped by role and package.
>
> The RFI API and the user interface arrive in M4–M9 (see [Roadmap](#roadmap)).

---

## What problem it solves

A road is built in layers, and each layer may only be laid where the layer below has been inspected and approved. On site, a contractor raises a **Request for Inspection (RFI)** for one layer over a stretch of road, an engineer inspects it, and the decision is recorded. In practice, progress reports are typed up separately and never match the approvals.

RoadTrack makes **approved RFIs the only source of progress**:
- It enforces the layer order **on the server**, along the chainage. A WMM RFI is refused wherever GSB is not approved underneath, and the error names the exact missing stretches, e.g. *"GSB not approved on 10+500 to 10+700"*.
- Progress (km done) is **calculated from approvals**, never typed in, with overlapping work counted once.
- A strip view shows every layer of a package, metre by metre, coloured by status.

### The six layers (bottom to top)
**Embankment → Subgrade → GSB → WMM → DBM → BC.** The order is configuration data and is never hard-coded in the logic.

### The RFI workflow
`DRAFT → SUBMITTED → SCHEDULED → INSPECTED → APPROVED / REJECTED / PARTLY_APPROVED`
- Contractors create, edit and submit RFIs for their own company's packages. Engineers assigned to the package schedule, inspect and decide.
- A **partial approval** approves one contiguous part of the range; each leftover piece becomes a new revision (`PKG-1/GSB/0042/R1`).
- A rejected RFI is corrected through a new revision.

### Variant B: revoked approval
A lab test can fail **after** approval. The engineer then **revokes** that part of the approval:
- The revocation is recorded as a new fact; the original approval is never edited or deleted.
- A **rework** draft is created for exactly the revoked stretch.
- **Every live RFI on every layer above** that stretch is flagged **at risk**, and certified progress drops to match.
- Flags are cleared bottom-up, by an engineer with a note, once the layer directly below is certified again.
- History is preserved: progress can be recalculated for any past moment.

---

## Architecture

```
Browser ──► nginx :8080 ──┬─ /        → React SPA (static)
                          └─ /api/v1  → Express API ──► PostgreSQL 17
```

- **Single origin.** nginx serves the SPA and proxies the API, so the browser never needs CORS.
- **Pure domain core.** Chainage, interval maths, the RFI state machine, layer rules, progress, the Variant B cascade and strip painting are plain functions with no database, clock or HTTP, tested in isolation.
- **Progress is never stored.** It is derived from approval, revocation and risk-flag facts, so it cannot drift from the approvals.
- **The database enforces the invariants too** (M2). It refuses invalid data even if application code has a bug, using:
  - GiST exclusion constraints (no overlapping open RFIs, no double revocation, disjoint revisions);
  - containment and relationship triggers;
  - the §7 state machine;
  - commit-time checks that the layer stack stays valid;
  - append-only facts and audit, plus an RFI status history;
  - a least-privilege application role.
- **Secure sessions (M3).** Login issues an HS256 JWT in an HttpOnly, SameSite=Strict cookie (`__Host-` prefixed in production). Every request re-checks the user, so logout, deactivation or a role change take effect at once. Every write must come from an allowed origin, carry a JSON body and a signed `X-CSRF-Token`. Failed logins are rate-limited. Details: [ARCHITECTURE.md §15](docs/ARCHITECTURE.md#15-security).
- **One lock per package.** Every write runs in `runPackageCommand` (package advisory lock, 5 s timeout → 503 `BUSY_RETRY`), so two engineers acting at once never both succeed. Dashboards read one consistent snapshot through `runSnapshotRead`.

Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) (design, data model, business rules, worked example). Decisions made during implementation: [`docs/DECISIONS.md`](docs/DECISIONS.md). Every requirement of the brief and of Variant B, traced to design, code and tests: [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md).

### Technology

| Area | Choice |
|---|---|
| Runtime | Node.js 22 (minimum 22.13) |
| API | Express 5, Zod 4, pino, helmet |
| Web | React 19, Vite 8, Tailwind CSS 4 |
| Database | PostgreSQL 17 (btree_gist, multiranges), Prisma 7.10.1 with `@prisma/adapter-pg`, hand-written SQL migrations |
| Tests | Vitest 5, fast-check (property tests), Supertest, Testing Library, `@vitest/coverage-v8` |
| Delivery | Docker Compose, GitHub Actions |

### Repository layout

```
apps/api           Express API: health endpoint (M0), pure domain logic in src/domain (M1),
                   database in prisma/ (schema, migrations) and src/db/ (transactions, errors, audit, seed) (M2)
apps/web           React + Vite + Tailwind SPA shell, served by nginx in Docker
packages/shared    Shared by API and web: chainage, interval maths, enums, Zod schemas
docker/            Database first-run init script
docs/              ARCHITECTURE.md, DECISIONS.md
.github/workflows  CI: lint, format, unit tests + coverage gate, build, integration, Compose smoke test
```

The domain modules and their responsibilities are listed in [ARCHITECTURE.md §4 "Code map"](docs/ARCHITECTURE.md#code-map-of-the-domain-m1).

---

## Getting started

### Prerequisites
- **Docker** with Docker Compose v2, to run the whole stack.
- **Node.js 22.13+** and npm, for local development and tests (`.nvmrc` pins major version 22).

### Configuration
All settings are documented in [`.env.example`](.env.example). To override the defaults, copy it to `.env`; `.env` files are never committed. Variables:
- Docker Compose: `POSTGRES_USER`, `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `SEED_USER_PASSWORD`, `JWT_SECRET`, `ALLOWED_ORIGINS`, `WEB_PORT`, `NODE_ENV`, `LOG_LEVEL`
- Authentication: `JWT_SECRET` (at least 32 bytes; the API refuses defaults and weak values in production) and `ALLOWED_ORIGINS` (origins allowed to send writes; https only in production). Change `ALLOWED_ORIGINS` if you change `WEB_PORT`.
- Running the API locally: `PORT`, `DATABASE_URL`
- Migrations and seed locally: `DATABASE_URL` (schema owner), optional `SEED_DATABASE_URL`
- Integration tests: `TEST_DATABASE_URL`
- Web dev server: `VITE_API_PROXY_TARGET`

The Compose file has **development-only** defaults, so the stack starts without a `.env`. Never use them in production.

### Run the stack (one command)

```bash
docker compose up --build
```

Then open **http://localhost:8080**. The API health check (through nginx) is http://localhost:8080/api/v1/health and returns `{"status":"ok","db":"ok",…}`. Stop with `Ctrl+C` or `docker compose down`; reset the database completely with `docker compose down -v`.

Startup order: `db` (healthy) → `migrate` (applies the migrations, then the idempotent seed; exits 0) → `api` → `web`. If a migration fails, the stack does not start.

**Sample data** (development only):
- **Users.** Password `roadtrack-dev-only`, or your `SEED_USER_PASSWORD`:
  - `admin@roadtrack.local`, `pm@roadtrack.local`
  - `engineer1@roadtrack.local` to `engineer3@roadtrack.local`
  - `contractor.alpha@roadtrack.local`, `contractor.beta@roadtrack.local`
- **Packages and layers.** Packages PKG-1 and PKG-2, and the six layers.
- **The panel scenario's starting point on PKG-1.** GSB is approved on 10+000–10+500 and 10+700–11+000, over approved Embankment and Subgrade.

**Signing in through the API** (the login screen arrives in M8). Every write needs the CSRF token, an allowed `Origin` and a JSON body:

```bash
jar=$(mktemp); base=http://localhost:8080/api/v1
token=$(curl -s -c $jar $base/auth/csrf | jq -r .csrfToken)
curl -s -b $jar -c $jar -H 'Origin: http://localhost:8080' -H 'Content-Type: application/json'   -H "X-CSRF-Token: $token" -d '{"email":"admin@roadtrack.local","password":"roadtrack-dev-only"}'   $base/auth/login
curl -s -b $jar $base/auth/me        # the signed-in user
curl -s -b $jar $base/packages       # packages visible to that user
```

> Today the app shows the shell with a live API and database status badge. The browser client for the API (CSRF handling included) is ready in `apps/web/src/lib/apiClient.js`; RFI screens arrive in M8–M9.

### Local development (without Docker)

```bash
npm ci                                                        # install all workspaces
npm run db:generate -w @roadtrack/api                         # generate the Prisma client
DATABASE_URL=postgresql://<owner>@… npm run db:setup -w @roadtrack/api   # migrate + seed
DATABASE_URL=postgresql://… JWT_SECRET=<32+ random bytes> \n  npm run dev -w @roadtrack/api                               # API on :4000 (needs PostgreSQL)
npm run dev -w @roadtrack/web                                 # web on :5173, proxies /api to the API
```

---

## Tests, coverage and builds

| Command | What it runs |
|---|---|
| `npm run check` | ESLint + Prettier check + all unit tests + web build: **run before every push** |
| `npm test` | unit tests of every workspace (shared, api, web), no coverage |
| `npm run test:coverage` | unit tests of shared and api **with the domain coverage gate**; fails below the thresholds |
| `npm run test:integration` | API and database integration tests against PostgreSQL 17: every DB rule, concurrency, seed and domain cross-checks; skipped unless `TEST_DATABASE_URL` is set (CI always sets it). The role must be allowed to create databases (each test file gets its own clone of a freshly migrated template) |
| `npm run db:migrate` / `db:drift` / `db:seed` / `db:setup` (`-w @roadtrack/api`) | apply migrations / fail on schema drift / idempotent seed / both |
| `npm run build` | production build of the web app |
| `npm run lint` / `npm run format:check` / `npm run format` | ESLint / Prettier check / Prettier write |

**Domain coverage gate** (`apps/api/src/domain/`, `packages/shared/src/`; no exclusions):

| Metric | Required | API domain | Shared |
|---|---:|---:|---:|
| Statements | 100% | 100% | 100% |
| Lines | 100% | 100% | 100% |
| Functions | 100% | 100% | 100% |
| Branches | 95% | 99.62% | 100% |

*(measured at commit `b9ece28` and unchanged in M2)*

The two uncovered API branches are unreachable defensive fallbacks, explained in [DECISIONS.md, DEC-08](docs/DECISIONS.md#dec-08--coverage-gate-thresholds-and-scope).

The domain tests include **property-based tests** checked against independent per-metre models, and the architecture's **worked Variant B example**, run step by step through the real planners with every invariant checked after each step.

**CI** (GitHub Actions) runs three jobs on every push to `main`:
1. lint, format, unit tests with the coverage gate, web tests, and build; coverage reports are uploaded as the `domain-coverage` artifact
2. on PostgreSQL 17: migrations on a fresh database, a schema drift check, the seed run twice, then the API and database integration suites
3. a Docker Compose smoke test from a clean volume:
   - health through nginx;
   - the migrate job succeeded;
   - seed data is present;
   - re-running migrate changes nothing;
   - the application role cannot modify the audit log.

Check the run under **Actions** on GitHub.

---

## Engineering workflow

- Work directly on **`main`**: fetch first, and make sure local `main` matches `origin/main` and the working tree is clean.
- Make small, focused [Conventional Commits](https://www.conventionalcommits.org/) (`feat(api): …`, `fix: …`, `test: …`, `docs: …`, `ci: …`), with tests in the same commit as the code.
- Run `npm run check` (and `npm run test:coverage` for domain changes) before pushing.
- Push normally (`git push origin main`) and **never force-push**. Confirm CI is green.
- Never commit `.env` files, secrets, the assignment PDF, coverage reports or build output.

Full details: [ARCHITECTURE.md §20](docs/ARCHITECTURE.md#20-engineering-workflow).

---

## Roadmap

| Milestone | Scope | Status |
|---|---|---|
| M0 | Monorepo, API and web skeletons, Docker Compose, CI, architecture | **done** |
| M1 | Pure domain: chainage and intervals, state machine, rule pipeline, coverage and progress, revisions and partial split, Variant B cascade and invariants, strip painting, coverage gate, documentation | **done** |
| M2 | Database schema, SQL constraints and triggers, transaction helpers, migrations, seed data | **done** |
| M3 | Authentication, CSRF protection, role-based access | **done** |
| M4–M5 | RFI workflow API, revisions, audit; partial approval | next |
| M6 | Variant B API: revocation, impact preview, flag resolution, as-of history | planned |
| M7 | Progress, strip view, planned vs actual, stuck stretches | planned |
| M8–M9 | Web application features and dashboards; admin setup of users, packages and layer order (M8) | planned |
| M10 | Hardening, final documentation, demo material | planned |

Open questions carried forward are listed in [DECISIONS.md, "Open items by milestone"](docs/DECISIONS.md#open-items-by-milestone).

Assumptions and deliberate interpretations of the brief: [ARCHITECTURE.md §22](docs/ARCHITECTURE.md#22-assumptions-and-deliberate-deviations-from-the-pdf).
