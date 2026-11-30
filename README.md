# RoadTrack

**RFI workflow with layer-wise progress monitoring.** Rodic Full Stack Developer case study, Assignment 4, **Variant B (Revoked approval)**.

Contractors raise Requests for Inspection (RFIs) for one road layer on a chainage range. Engineers inspect and approve, reject, partly approve, or later revoke them. Progress is derived **only** from approved RFIs, the order of layers (Embankment → Subgrade → GSB → WMM → DBM → BC) is enforced on the server along the chainage, and a revoked approval puts every upper-layer RFI on that stretch **at risk** while keeping the full history.

> **Status: Milestone M0 (project foundation) is complete.** The monorepo, API and web skeletons, Docker Compose stack and CI are in place and verified in CI. Domain features arrive milestone by milestone (see [Roadmap](#roadmap)).

---

## Quick start (one command)

Requirements: Docker with Docker Compose v2.

```bash
docker compose up --build
```

Then open **http://localhost:8080**.

| Check | URL |
|---|---|
| Web app | http://localhost:8080 |
| API health (through nginx) | http://localhost:8080/api/v1/health → `{"status":"ok","db":"ok",...}` |

Stop with `Ctrl+C`, or `docker compose down`. To reset the database completely (this re-runs the first-time init script), run `docker compose down -v`.

The Compose file has **development-only** defaults so the single command works without any setup. To change ports or passwords, copy `.env.example` to `.env` and edit it. `.env` files are never committed.

---

## Local development (without Docker)

Requirements: Node.js **22.13 or newer** (see `.nvmrc`), npm 10+, and a PostgreSQL 17 instance for the API.

```bash
npm ci                                   # install all workspaces

# API (http://localhost:4000), needs DATABASE_URL (see .env.example)
DATABASE_URL=postgresql://user:pass@localhost:5432/roadtrack npm run dev -w @roadtrack/api

# Web (http://localhost:5173), proxies /api to the API
npm run dev -w @roadtrack/web
```

## Tests and quality checks

```bash
npm run lint             # ESLint
npm run format:check     # Prettier
npm test                 # unit tests in every workspace
npm run build            # production build of the web app
npm run check            # all of the above
```

**Integration tests** run against a real PostgreSQL database and only when one is configured explicitly:

```bash
TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/roadtrack_test npm run test:integration
```

Without `TEST_DATABASE_URL` they are skipped locally. In CI they always run against PostgreSQL 17 and the build fails if they cannot.

---

## Architecture

The full design, including business rules, data model, concurrency model and the Variant B cascade, is in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

```
Browser ──► nginx :8080 ──┬─ /        → React SPA (static)
                          └─ /api/v1  → Express API ──► PostgreSQL 17
```

- **Single origin.** nginx serves the SPA and proxies the API, so the browser never needs CORS.
- **Pure domain core.** Chainage interval maths, the RFI state machine and the layer rules are plain functions with no database, tested in isolation.
- **The database enforces invariants too.** GiST exclusion constraints, triggers and append-only audit tables back up the application checks.
- **Progress is never stored.** It is always derived from approval and revocation facts, so it cannot drift from the approvals.

### Repository layout

```
apps/api           Express API (Node 22)
apps/web           React + Vite + Tailwind SPA, served by nginx in Docker
packages/shared    Code shared by API and web (constants; chainage and schemas later)
docker/            Database first-run init script
docs/              Architecture and design decisions
.github/workflows  CI: lint, tests, PostgreSQL integration tests, Compose smoke test
```

### Technology choices

| Area | Choice | Why |
|---|---|---|
| Database | PostgreSQL 17 | Range types, exclusion constraints, multiranges, advisory locks and triggers fit the chainage and audit rules directly |
| ORM | Prisma 7 (from M2) | Versioned migrations and safe queries; raw SQL where Prisma stops |
| API | Node.js 22 + Express 5 + Zod | Small, well-understood, one validation language for client and server |
| Web | React 19 + Vite 8 + Tailwind 4 | Fast development loop and a consistent UI |
| Tests | Vitest + Supertest + Testing Library | One fast test runner for every workspace |
| Delivery | Docker Compose + GitHub Actions | One-command start; the same stack is verified in CI |

---

## Engineering workflow

- **`main` is the primary development branch.** Work is committed in small, meaningful steps and pushed directly to `main` once the relevant tests pass locally.
- **Short-lived feature branches** are used only when genuinely needed (for example, a risky change that should be verified by CI before it reaches `main`). They are merged back into `main` and then removed.
- **History is never rewritten** on `main`: no force-pushes.
- **Commits** follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `test:`, `docs:`, `chore:`, `refactor:`, `build:`, `ci:`).
- **Authorship:** every commit is authored and committed by the project owner. Author and committer identity are checked before each push, and commit messages carry no AI co-author attribution.
- **CI** (GitHub Actions) runs on every push to `main`: lint, format check, unit tests, build, PostgreSQL integration tests and the Docker Compose smoke test.

## Roadmap

| Milestone | Scope | Status |
|---|---|---|
| M0 | Monorepo, API and web skeletons, Docker Compose, CI, architecture docs | done |
| M1 | Domain core: chainage maths, state machine, layer rules, partial split, cascade, progress | planned |
| M2 | Database schema, migrations, constraints, seed data | planned |
| M3 | Authentication, CSRF protection, role-based access | planned |
| M4–M5 | RFI workflow API, revisions, partial approval | planned |
| M6 | Variant B: revocation, at-risk cascade, historical progress | planned |
| M7 | Progress, strip view, planned vs actual, stuck stretches | planned |
| M8–M9 | Web application features and dashboards | planned |
| M10 | Hardening, final documentation, demo material | planned |

Assumptions and deliberate interpretations of the brief are listed in [docs/ARCHITECTURE.md §22](docs/ARCHITECTURE.md#22-assumptions-and-deliberate-deviations-from-the-pdf).
