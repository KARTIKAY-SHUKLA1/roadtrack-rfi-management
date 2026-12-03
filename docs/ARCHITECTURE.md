# RoadTrack: Architecture

**RFI workflow with layer-wise progress monitoring.** Rodic Full Stack Case Study, Assignment 4, **Variant B (Revoked approval)**.

| | |
|---|---|
| Status | Approved blueprint v3.1; implementation complete (M0–M10), document updated in M10 (2026-12-03) |
| Scope | Web application: React SPA + Express API + PostgreSQL |
| Source of truth for requirements | Rodic case-study PDF (not stored in this repository) |
| Decisions made during implementation | [`DECISIONS.md`](DECISIONS.md) |
| Requirement-by-requirement traceability | [`REQUIREMENTS.md`](REQUIREMENTS.md) |

This document records **what** the system does, **why** it is built this way, and the **rules** it enforces. Sections 21 (business rules) and 22 (assumptions) are the definitive lists.

### Implementation status

| Part | State |
|---|---|
| M0 foundation: monorepo, API and web skeletons, Docker Compose, CI | **implemented** |
| M1 pure domain (§6–§12): chainage, intervals, enums and schemas (`packages/shared`); layers, state machine, rule pipeline, coverage, revisions, Variant B cascade, invariants and strip painting (`apps/api/src/domain`) | **implemented and tested**, coverage-gated in CI |
| M2 database (§5, §13, §14): Prisma schema, hand-written SQL migrations (constraints, triggers, grants), transaction helpers, error mapper, status history, migrate service and idempotent seed | **implemented and tested** against PostgreSQL 17 (integration suite in CI) |
| M3 authentication and request security (§15): JWT sessions, logout, CSRF and origin checks, JSON-only writes, rate-limited login, role and scope guards, the error-status table, scoped package reads | **implemented and tested** (unit + PostgreSQL integration security suite) |
| M4–M7 API (§7–§12, §16): RFI workflow with audit, partial approval, Variant B revocation and flag resolution, progress, strip view, plans, stuck stretches, development clock | **implemented and tested** (PostgreSQL integration suites, including the panel scenario and the full Variant B walkthrough) |
| M8–M9 web application (§18): sign-in, RFI flows, admin setup, dashboard, strip view, Variant B screens, audit viewer | **implemented and tested** (Testing Library suites; real-browser review in M10) |
| M10: demo data, accessibility fixes, configurable proxy trust, documentation, deployment plan, demo material | **done** |
| Deployment and submission: public landing page, sign-in with demo accounts, Vercel + Render + Neon (live), recording on the live site | **done**, live at https://roadtrack-rfi-management.vercel.app |

§24 lists every milestone with its status.

---

## 1. Problem in one paragraph

A road is built in layers, bottom to top: **Embankment → Subgrade → GSB → WMM → DBM → BC**. A layer may be built on a stretch of road only after the layer below has been approved over that whole stretch. Contractors raise a **Request for Inspection (RFI)** for one layer on a chainage range, and an engineer inspects it and approves it, rejects it, or approves part of it.

Today progress reports are typed up separately and never match the approvals. RoadTrack makes **approved RFIs the only source of progress**, enforces layer order **on the server**, and shows planned against actual progress and stuck stretches.

**Variant B:** a lab test can fail after approval. The engineer then **revokes** the approval. Every upper-layer RFI on that stretch becomes **at risk**, and progress drops to match, while the full history is preserved.

---

## 2. Glossary

| Term | Meaning |
|---|---|
| Chainage | Distance along the road, written `km+mmm` (e.g. `12+300` = 12 300 m) |
| Package | One contract: a 20 km stretch `0+000`–`20+000` given to one contractor company |
| RFI | Request for Inspection, for one package, one layer and one chainage range |
| Revision | A corrected RFI under the same number: `PKG-1/GSB/0042/R1` |
| Approval segment | An immutable fact: "this stretch of this layer was approved at time T by user U" |
| Revocation | An immutable fact: "this part of that approval was revoked at time T, with a reason and lab reference" |
| Risk flag | Marks part of an upper-layer RFI as at risk because something below it was revoked |
| Certified coverage | Approved coverage minus revoked parts minus at-risk parts. This is what counts as progress. |

---

## 3. Requirements map

| Requirement (PDF) | Where it is handled | State |
|---|---|---|
| Server-side state machine with role checks | §7, `domain/stateMachine.js`, `rfi/service.js` | done (domain M1, API M4, UI M8) |
| Layer rule with the missing stretches named in the error | §9, `domain/rules/lowerLayerCertified.js` | done (M1, M4) |
| No overlapping open or approved RFIs on a layer | §9, `domain/rules/noOverlapOnLayer.js` + DB1, DB5, DB6 | done (M1, M2, M4) |
| Partial approval splits the RFI | §8, `domain/revisions.js` | done (M1, API M5, UI M8) |
| Revisions `/R1`, `/R2`, … | §8, `domain/revisions.js` | done (M1, M4) |
| Progress only from approvals, overlaps counted once | §10, `domain/coverage.js`, SQL `rt_certified` | done (M1, M5, dashboard M9) |
| Strip view (chainage × layers, coloured, clickable) | §10, `domain/paint.js`, `rfi/reports.js`, web `features/strip` | done (M1, M7, M9) |
| Planned vs actual, days behind | §10, `domain/planning.js` | done (M7, M9) |
| Stuck stretches (30 days / 48 hours) | §10, BR-41, `domain/stuck.js` | done (M7, M9) |
| Two engineers at once: exactly one succeeds | §13 | done (M2 locks, M4 commands, M8 message) |
| Audit trail (who, what, old, new, when) | §14 | done (every command since M4; viewer M9) |
| Tests for chainage logic and state machine | §17 | done (M1) |
| **Variant B**: revoke, flag upper layers, drop progress | §11, §12, `domain/cascade.js`, `domain/invariants.js`, `rfi/revocation.js`, `rfi/flags.js` | done (M1, M6a, M6b, M9) |
| One-command start with sample data | §19 | done: `migrate` service + idempotent seed (M2), demo story (M10, DEC-39) |

**Panel acceptance scenario.** Automated end to end in the API integration suite (M4, M5) and run in a real browser in M10 (recorded demo, `docs/DEMO.md`):
1. GSB is approved on `10+000–10+500` and `10+700–11+000`.
2. A WMM RFI for `10+000–11+000` is refused with *"GSB not approved on 10+500 to 10+700"*.
3. A WMM RFI for `10+000–10+500`, approved only on `10+000–10+300`, gives WMM km done = **0.300**.
4. Two browsers approve the same RFI at once: one succeeds, the other gets a clear 409 message.

---

## 4. System architecture

```
                 ┌──────────────────── single origin (nginx :8080) ────────────────────┐
 Browser ──HTTPS─►  /            → React SPA (static files)                              │
                 │  /api/v1/*    → reverse proxy → API (Express, Node 22)                │
                 └──────────────────────────────┬──────────────────────────────────────┘
API layers:
  routes → middleware [requestId · helmet · origin check · CSRF · auth (JWT cookie) · Zod]
         → controllers (HTTP only)
         → services (runPackageCommand / runSnapshotRead, audit)
         → domain (PURE functions: layers · stateMachine · rules · coverage · revisions
                   · cascade · invariants · paint)
         → repositories (Prisma 7.10.1, prisma-client-js + @prisma/adapter-pg)
                                             ▼
            PostgreSQL 17 (btree_gist · exclusion constraints · multirange triggers
                           · lock assertion · immutability triggers)
```

### Repository layout (npm workspaces)

```
apps/api         Express API: src/domain (pure rules, M1), prisma/ + src/db (database, M2),
                 src/auth + src/middleware (security, M3), src/rfi (RFI, Variant B and report
                 services, M4–M7), src/admin, src/routes
apps/web         React + Vite + Tailwind SPA: src/features (auth, rfis, admin, dashboard, strip,
                 flags, audit, reports), src/components, src/lib
packages/shared  Shared by both: chainage, interval maths, enums, Zod schemas, constants
docs/            This document, DECISIONS, REQUIREMENTS, DEPLOYMENT, DEMO, screenshots/, slides
```

### Code map of the domain (M1)

Every function is pure: inputs in, frozen results out, no database, clock or HTTP. The caller supplies all facts and the as-of time.

| Module | Responsibility | Main exports |
|---|---|---|
| `packages/shared/src/chainage.js` | `km+mmm` ↔ integer metres (§6) | `parseChainage`, `formatChainage`, `formatRange`, `PACKAGE_LENGTH_M`, `MAX_CHAINAGE_M` |
| `packages/shared/src/intervals.js` | half-open interval maths (§6) | `makeRange`, `isRange`, `rangeLength`, `normalize`, `union`, `intersect`, `subtract`, `totalLength`, `overlaps`, `contains` |
| `packages/shared/src/enums.js` | domain vocabulary | `ROLES`, `RFI_STATUS`, `OPEN_RFI_STATUSES`, `LIVE_RFI_STATUSES`, `RFI_ACTIONS`, `RFI_ORIGIN`, `FLAG_RESOLUTION`, `REVOCATION_SOURCE`, `STRIP_STATUS`, `ERROR_CODES` |
| `packages/shared/src/schemas.js` | Zod input schemas | `chainageString`, `rangeSchema`, `chainageRangeInput`, `roleSchema`, `rfiStatusSchema` |
| `apps/api/src/domain/types.js` | JSDoc shapes mirroring the planned tables | (types only) |
| `apps/api/src/domain/errors.js` | `DomainError` (thrown) and `violation()` (returned) | `DomainError`, `violation` |
| `apps/api/src/domain/layers.js` | configurable layer order | `assertValidLayerOrder`, `orderLayers`, `lowerLayerOf`, `layersAbove` |
| `apps/api/src/domain/stateMachine.js` | §7 transitions, role and scope, action payloads | `TRANSITIONS`, `assertTransition`, `allowedActions`, `validateActionPayload` |
| `apps/api/src/domain/rules/` | §9 rule pipeline | `runRules`, `RULESETS`, `rangeInsidePackage`, `lowerLayerCertified`, `notAtRisk`, `noOverlapOnLayer` |
| `apps/api/src/domain/coverage.js` | §10 approved, risk and certified coverage, as of T | `effectiveApproved`, `openRisk`, `certified`, `progress`, `kmDone` |
| `apps/api/src/domain/revisions.js` | §8 numbering and partial-approval split | `formatRfiNumber`, `nextRevisionNumbers`, `validatePartialApproval`, `splitLeftovers`, `planRevisionChildren` |
| `apps/api/src/domain/cascade.js` | §11 revocation plan, cascade, flag guards | `revocationImpact`, `supersededFlags`, `checkClearFlag`, `checkResolveByRevoke`, `flagRevocationRanges` |
| `apps/api/src/domain/invariants.js` | §11 invariants as checkable breaches | `checkFoundation`, `checkStack`, `checkRevocations`, `checkRevisionTree`, `checkInvariants` |
| `apps/api/src/domain/paint.js` | §10 strip-view colours | `STRIP_PRIORITY`, `paintRanges`, `paintStrip` |
| `apps/api/src/domain/access.js` | package scope (§15, M3): who acts on and who sees a package | `isContractorOf`, `isAssignedTo`, `canViewPackage` |
| `apps/api/src/domain/index.js` | the public surface of the domain | re-exports all of the above |

### Why this shape
- **Pure domain core.** The hard rules (interval maths, the state machine, layer rules, the cascade) are plain functions with no database or HTTP. They are tested in milliseconds and read like the specification.
- **Services own transactions.** One place decides that an operation happens completely or not at all.
- **Shared package.** Client and server parse `10+500` identically and share Zod schemas. The UI validates early for usability, and the server is always the authority.
- **Modular monolith.** One bounded context with strong transactional needs. Splitting it into services would add distributed-consistency risk for no benefit.

### Stack rationale

| Choice | Reason |
|---|---|
| PostgreSQL 17 | Range types, GiST exclusion constraints, multiranges, advisory locks and triggers map directly onto the chainage and audit problems |
| Prisma 7.10.1 (stable) | Type-safe queries and versioned migrations. Raw SQL is used exactly where Prisma stops (constraints, triggers, locks). The npm `latest` tag pointed at an 8.0 release candidate, which we avoid. |
| Zod | One validation language for client and server |
| Express | Small, well understood, easy to layer |
| React + Vite + Tailwind | Fast feedback loop, utility CSS for consistent UI |
| Vitest + Supertest | Fast, ESM-native, same runner for both apps |
| Docker Compose | One-command start, the same stack in CI |

---

## 5. Data model

> **Status: implemented (M2).**
> - **Tables:** `apps/api/prisma/migrations/20261201000000_init/migration.sql`.
> - **Functions and triggers:** `…000100_integrity`.
> - **Grants:** `…000200_grants`.
> - **Prisma mirror:** `apps/api/prisma/schema.prisma`.
>
> Every rule below is proven by the PostgreSQL 17 integration suite in `apps/api/test/integration/db/`. The M1 domain shapes in `apps/api/src/domain/types.js` map onto these rows (camelCase fields, timestamps as epoch milliseconds).

**Conventions:**
- Chainage is stored in **integer metres**. Ranges are **half-open** `[start, end)`; each range table has a generated `int4range` column `chainage` for exclusion constraints.
- Timestamps are `timestamptz(3)` (millisecond precision, the domain's unit), stored in UTC and displayed in IST. Every Prisma connection pins its session to UTC (`createPrisma`).
- Reference data (company, project, package, layer) uses integer identity keys. Everything else uses UUIDs; audit and history rows use bigint identities.
- All foreign keys are `ON DELETE RESTRICT ON UPDATE NO ACTION`. History can never be deleted by a cascade.

### Tables

| Table | Key columns | Notes |
|---|---|---|
| `company` | id, name, kind (CONTRACTOR / CLIENT) | kind is immutable |
| `app_user` | id, email, password_hash, name, role, company_id?, is_active, token_version, created_at | `user` is reserved in PostgreSQL ([DEC-20](DECISIONS.md#dec-20--app_user-instead-of-user)); role ∈ CONTRACTOR, ENGINEER, PROJECT_MANAGER, ADMIN; a contractor belongs to a CONTRACTOR company; e-mail stored lower-case |
| `project` | id, code, name | groups packages ([DEC-21](DECISIONS.md#dec-21--project-table)) |
| `package` | id, project_id, code, name, start_m = 0, end_m = 20000, contractor_company_id | bounds fixed by CHECK (BR-02); contractor company must be CONTRACTOR |
| `package_engineer` | package_id, user_id | engineers allowed to act on a package (role ENGINEER only) |
| `layer` | id, code, name, sequence | global order; frozen once any RFI exists |
| `rfi_counter` | package_id, layer_id, next_serial | race-free serial allocation (`UPDATE … RETURNING` under the package lock) |
| `rfi` | id, package_id, layer_id, serial, revision, parent_rfi_id, root_rfi_id, origin, origin_revocation_id, start_m, end_m, **chainage (generated int4range)**, status, description, created_by, submitted_at, scheduled_for, scheduled_by, inspected_at, inspected_by, inspection_notes, decided_at, decided_by, decision_reason, version, created_at, updated_at | number `PKG-1/GSB/0042/R1` is derived; CHECKs require the columns each status needs (§7 guards) |
| `approval_segment` | id, rfi_id, package_id, layer_id, start_m, end_m, chainage, approved_by, approved_at | append-only fact |
| `revocation` | id, approval_segment_id, operation_id, package_id, layer_id, start_m, end_m, chainage, source (LAB_TEST / FLAG_RESOLUTION), source_flag_id?, reason, lab_test_ref?, revoked_by, revoked_at | append-only fact; `operation_id` groups the pieces of one command (DEC-12); lab reference is text ([DEC-23](DECISIONS.md#dec-23--lab-test-reference-is-a-text-field)) |
| `risk_flag` | id, rfi_id, revocation_id, package_id, layer_id, start_m, end_m, chainage, raised_at, resolved_at?, resolved_by?, resolution?, resolution_note?, resolution_revocation_id? | **one row per contiguous piece** ([DEC-11](DECISIONS.md#dec-11--db14-risk-flag-uniqueness-versus-multi-piece-flags)); resolution columns are write-once |
| `rfi_status_history` | id, rfi_id, package_id, from_status?, to_status, changed_at, changed_by, request_id? | append-only; written by trigger ([DEC-07](DECISIONS.md#dec-07--strip-classification-timing-d6)) |
| `plan` | id, package_id, version, uploaded_by, uploaded_at, is_active | one active plan per package; only `is_active` true → false may change |
| `plan_entry` | plan_id, layer_id, month (first day), planned_m | append-only, monthly increments |
| `audit_log` | id, entity_type, entity_id, action, actor_id?, actor_role?, old_value (jsonb), new_value (jsonb), reason, request_id, created_at | append-only |

`rfi.origin` ∈ `NEW`, `REJECTION_REVISION`, `PARTIAL_LEFTOVER`, `REVOCATION_REWORK`.
`risk_flag.resolution` ∈ `CLEARED`, `REVOKED`, `SUPERSEDED`.

**Progress is never stored.** It is always derived from the fact tables (§10). The client's original problem was reports that never matched approvals. A stored progress figure can drift; a derived one cannot. The same formulas exist in SQL (`rt_effective_approved`, `rt_open_risk`, `rt_certified`, all with an optional as-of time), cross-checked against `coverage.js`.

### Database-enforced rules

Custom errors use SQLSTATEs `RT001`–`RT013` (catalogue in §16). Test files are in `apps/api/test/integration/db/`.

| ID | Mechanism | Rule | Tests |
|---|---|---|---|
| DB1 | exclusion `rfi_open_no_overlap` (`package_id =, layer_id =, chainage &&`) WHERE status IN (SUBMITTED, SCHEDULED, INSPECTED) | open RFIs on one layer never overlap | `constraints.rfi`, `concurrency` |
| DB2 | exclusion `revocation_no_double` (`approval_segment_id =, chainage &&`) | no metre of an approval is revoked twice | `constraints.revocations`, `grants` |
| DB3 | triggers `rt_30_shape*` (RT004 containment, RT005 relationships) | RFI ⊆ package; child ⊆ parent with the same package, layer, serial and root, revision = tree max + 1; origin rules (rejection revision of a REJECTED parent, leftovers disjoint from the parent's approval, rework ⊆ its revocation of the parent); segment ⊆ RFI; revocation ⊆ segment and not earlier than it; flag ⊆ revocation ∩ live range of a live RFI on a layer above; approvers, revokers and resolvers are engineers assigned to the package; contractor users and packages belong to CONTRACTOR companies | `constraints.revisions`, `.approvals`, `.revocations`, `.flags`, `.reference` |
| DB4 | unique `approval_segment_rfi_id_key` | one approval decision per RFI | `constraints.approvals` |
| DB5 | trigger `rt_40_no_overlap` on approval_segment (RT002) | a new approval never overlaps effective approved coverage (at-risk metres included, revoked metres free) | `constraints.approvals` |
| DB6 | trigger `rt_40_submit_overlap` on rfi (RT003) | an RFI becoming SUBMITTED never overlaps effective approved coverage | `constraints.rfi`, `concurrency` |
| DB7 | trigger `rt_00_lock` → `rt_assert_package_lock()` (RT001) on rfi, approval_segment, revocation, risk_flag, rfi_counter | writes are refused unless the transaction holds the package advisory lock | `constraints.rfi`, `.flags`, `transactions` |
| DB8 | CHECK constraints | `0 ≤ start < end`; status-dependent columns; REJECTED needs a reason; resolution columns consistent; CLEARED requires a note; REVOKED requires `resolution_revocation_id`; LAB_TEST requires `lab_test_ref`, FLAG_RESOLUTION its source flag | all `constraints.*` |
| DB9 | triggers `rt_10_*` (RT010–RT013) | audit_log, approval_segment, revocation, rfi_status_history and plan_entry refuse UPDATE, DELETE and TRUNCATE; rfi and risk_flag refuse DELETE and TRUNCATE; flag facts immutable and resolution write-once; RFI identity never changes; RFI range frozen after DRAFT; layer order frozen once RFIs exist; company kind immutable | `constraints.immutability`, `.flags`, `.reference` |
| DB10 | exclusion `rfi_siblings_disjoint` (`parent_rfi_id =, chainage &&`) | sibling revisions are always disjoint | `constraints.revisions` |
| DB11 | exclusion `rfi_one_revision_per_rejection` (btree, WHERE origin = REJECTION_REVISION) | one revision per rejection | `constraints.revisions` |
| DB12 | exclusion `rfi_one_rework_per_revocation` (btree, WHERE origin = REVOCATION_REWORK) | one rework draft per revocation | `constraints.revisions` |
| DB13 | CHECK constraints | `(parent_rfi_id IS NULL) = (origin = 'NEW')`; `(revision = 0) = (origin = 'NEW')`; `(origin = 'REVOCATION_REWORK') = (origin_revocation_id IS NOT NULL)`; roots satisfy `root_rfi_id = id` | `constraints.revisions` |
| DB14 | `rfi_number_key (package_id, layer_id, serial, revision)`; `risk_flag_pieces_disjoint`; exclusion `plan_one_active`; unique codes | identity and uniqueness; flag pieces of one (RFI, revocation) neither overlap nor touch (DEC-11) | `constraints.rfi`, `.flags`, `.reference` |
| DB15 | grants (migration 3) | the application role `roadtrack_app` has only SELECT/INSERT on audit_log, approval_segment, revocation, rfi_status_history and plan_entry; no DELETE except on package_engineer; no TRUNCATE | `grants` |
| DB16 | trigger `rt_20_status` (RT006) | an RFI is inserted as DRAFT v0; status changes only along §7; every update sets `version = OLD.version + 1` | `constraints.rfi` |
| DB17 | triggers `rt_50_history_*` (RT008, RT005) | every insert and status change writes `rfi_status_history` with the command clock and actor; missing context or a clock going backwards is refused | `constraints.history`, `transactions` |
| DB18 | deferred constraint trigger `rt_90_approval_state` (RT009, at COMMIT) | APPROVED ⇔ full segment, no revocations; PARTLY_APPROVED ⇔ partial or partly revoked, something left; REVOKED ⇔ nothing left; other statuses have no segment | `constraints.approvals`, `.revocations`, `transactions` |
| DB19 | deferred constraint trigger `rt_95_invariants` → `rt_package_invariant_breaches()` (RT007, at COMMIT) | I-Foundation and I-Stack (§11) hold for the package after every transaction | `constraints.invariants`, `crosscheck.*` |

DB16–DB19 go beyond the blueprint ([DEC-22](DECISIONS.md#dec-22--database-backstops-beyond-db1db15)). Because DB18 and DB19 run at commit, the writes inside one command may come in any order. The insert-time rules (DB3) do impose an order:
- PARTLY_APPROVED parent and its segment before its leftovers;
- REJECTED parent before its revision;
- revocation before its rework;
- for a flag-resolution revocation, all pieces while the source flag is still open, then the flag's resolution;
- a flag while its RFI's live range still contains it.

**What stays at application level** (checked first, with precise messages): role and scope of the acting user (§7, §15), the own-layer `notAtRisk` approval guard (§9), the CLEARED guard `checkClearFlag` (§11; it is stricter than DB19, which accepts a clear when another open flag of the same RFI still covers the metres), "proper sub-range" and "exactly X ∩ live range" planning (§8, §11, the database only checks containment, and DB19 catches a missing flag), automatic superseding (a stale open flag only understates certified progress), and the optimistic `version` comparison that yields `STALE_RFI`.

**Why some rules exist in both the application and the database:** the application check runs first and returns a precise message (*"GSB not approved on 10+500 to 10+700"*). The database check guarantees the invariant even if application code has a bug. Both are tested.

### Prisma representation
- `int4range` columns are declared as `Unsupported("int4range")? @default(dbgenerated())`. Exclusion constraints, CHECK constraints, triggers, functions, grants and `btree_gist` live in hand-written SQL migrations, and `npm run db:drift` (`prisma migrate diff --from-config-datasource --to-schema … --exit-code`) reports **zero drift**; CI runs it.
- Partial unique keys (DB11, DB12, one active plan) are written as `EXCLUDE USING btree (… WITH =) WHERE …`, which Prisma ignores, instead of partial indexes, which Prisma would report as drift ([DEC-24](DECISIONS.md#dec-24--partial-unique-keys-as-exclusion-constraints)).
- The `extensions = [...]` datasource property is still a preview feature in Prisma 7, so the extension is declared in SQL only.
- Every relation declares `onDelete: Restrict, onUpdate: NoAction` to match the SQL.
- The `prisma-client-js` generator writes a JavaScript client to `apps/api/generated/prisma` (git-ignored; created by `npm run db:generate`).

---

## 6. Chainage representation and interval algorithms

> **Status: implemented (M1.1, M1.2)** in `packages/shared/src/chainage.js` and `intervals.js`.

### Chainage text ↔ integer metres
- `12+300` ↔ `12300`. All chainage is stored and computed in **whole metres**; integers avoid floating-point drift. Kilometres appear only when progress is reported (§10).
- `parseChainage(text)` trims surrounding whitespace, then requires **`/^(0|[1-9]\d{0,2})\+(\d{3})$/`** (decision D5):
  - kilometres: `0`, or 1–3 digits without a leading zero
  - metres: exactly three digits
  - nothing else: no signs, decimals, inner spaces, other separators or non-ASCII digits
- Accepted: `0+000`, `10+500`, `20+000`, `999+999`, ` 12+300 `. Refused: `10+50`, `010+500`, `00+500`, `10.5+000`, `-1+000`, `10 +500`, `１０+５００`.
- `formatChainage(metres)` accepts whole metres from 0 to `MAX_CHAINAGE_M` (999 999, i.e. `999+999`) and always writes three metre digits.
- Invalid input raises `ChainageError` with code `INVALID_CHAINAGE`.
- **Package bounds are a business rule, not a parsing rule:** `parseChainage('20+001')` returns 20001, and `rangeInsidePackage` (§9) refuses it for a 20 km package. Every package covers `0+000`–`20+000` (`PACKAGE_LENGTH_M` = 20 000, BR-02).

### Half-open ranges
- A range is `{ start, end }` in metres covering `[start, end)`: the start metre is included, the end metre is not. Length = `end − start`.
- `[10000,10500)` and `[10500,10700)` **touch but do not overlap**.
- `makeRange(start, end)` requires whole metres with `0 ≤ start < end ≤ 999 999` (minimum length 1 m) and returns a frozen range; otherwise it raises `IntervalError` with code `INVALID_RANGE`.

### Interval operations
Every list operation first **normalizes** its inputs, so callers can pass unsorted, overlapping or touching ranges. Results are always normalized: sorted, with no overlapping or touching neighbours, so each metre appears once. All functions are pure, never mutate their inputs and return frozen results.

| Function | Result |
|---|---|
| `normalize(list)` | sorted list with overlapping **and touching** ranges merged |
| `union(a, b)` | every metre in `a` or `b`, once |
| `intersect(a, b)` | every metre in both; drives the at-risk cascade |
| `subtract(a, b)` | every metre of `a` not in `b`; produces "missing stretches". Because `b` is normalized first, overlapping or duplicate pieces of `b` never remove a metre twice. |
| `totalLength(list)` | metres covered, overlaps counted once |
| `overlaps(x, y)` / `contains(outer, inner)` | single-range tests; touching ranges do not overlap, a range contains itself |

Layer rule: `missing = subtract([requested], certified(lowerLayer))` (§9). Strip painting (§10) lives in the API domain (`paint.js`), not in `shared`.

---

## 7. RFI state machine

| From | Action | To | Role | Guards |
|---|---|---|---|---|
| – | create | DRAFT | Contractor | package belongs to their company; range inside package |
| DRAFT | edit | DRAFT | Contractor (same company) | range may change only in DRAFT |
| DRAFT | submit | SUBMITTED | Contractor | layer rule (BR-30), overlap rule (BR-31) |
| SUBMITTED | schedule | SCHEDULED | Engineer on package | `scheduled_for` set |
| SCHEDULED | inspect | INSPECTED | Engineer on package | inspection notes |
| INSPECTED | approve | APPROVED | Engineer on package | layer rule **re-checked**; no open risk flag on the range |
| INSPECTED | reject | REJECTED | Engineer on package | reason |
| INSPECTED | partApprove | PARTLY_APPROVED | Engineer on package | proper sub-range (BR-32); reason; creates leftover revisions |
| REJECTED | revise | *(new revision in DRAFT)* | Contractor | at most one per rejection |
| APPROVED / PARTLY_APPROVED | revoke *(Variant B)* | REVOKED or PARTLY_APPROVED | Engineer on package | reason + lab test reference; range ⊆ effective approved range |

> **Status: implemented (M1.5)** in `apps/api/src/domain/stateMachine.js`; exposed through action endpoints in M4.

The table above is the single source of truth (`TRANSITIONS`). Action names are those of `RFI_ACTIONS`: `create`, `edit`, `submit`, `schedule`, `inspect`, `approve`, `reject`, `partApprove`, `revise`, `revoke`.

- `assertTransition(rfi, action, actor, pkg, outcome?)` returns the resulting status or throws a `DomainError`. Pass `rfi = null` for `create`. `revoke` has two possible results, so the caller passes `outcome = { fullyRevoked }`, computed by the cascade (§11).
- `allowedActions(rfi, actor, pkg)` lists what the actor may do now. Both functions evaluate the same table through the same function, so they always agree.
- **Check order:** input shape → known action → **role** → **scope** → **status**.
  - Scope comes before status, so someone outside the company or package learns nothing about an RFI's status (out of scope becomes 404, BR-61).
  - Contractors act on packages whose `contractorCompanyId` is their company.
  - Engineers act on packages in their `packageIds`.
  - Project managers and admins have no RFI actions.
- **Errors:** `FORBIDDEN_ROLE`, `FORBIDDEN_SCOPE`, `INVALID_TRANSITION`, or `VALIDATION` for malformed input (unknown action or status, missing actor or package, an RFI of another package).
- `validateActionPayload(action, payload)` checks the input each action needs, with strict Zod schemas (unknown fields refused). Field names are the §5 columns in camelCase:

| Action | Required input |
|---|---|
| `schedule` | `scheduledFor`: whole epoch milliseconds ≥ 0 |
| `inspect` | `inspectionNotes`: non-blank text |
| `reject` | `reason`: non-blank text |
| `partApprove` | `approvedRange` (a range) + `reason` |
| `revoke` | `range` (the revoked range) + `reason` + `labTestRef` |
| `create`, `edit`, `submit`, `approve`, `revise` | no action input (RFI content for create/edit is validated by the M4 request schemas and §9 rules) |

A wrong `reason` alone gives `REASON_REQUIRED`, a wrong `labTestRef` alone gives `LAB_REF_REQUIRED`, and anything else gives `VALIDATION`, with every field listed in `details.issues`.

**Not checked by the state machine** (data-dependent guards): the layer, overlap and risk rules (§9), "proper sub-range" (§8), "range ⊆ effective approved range" (§11), and "at most one revision per rejection" (DB11 + the M4 service).

Action endpoints (`POST /rfis/:id/approve`) are used instead of `PATCH {status}`. Each action has its own payload, role and guards, and a generic status patch invites the client to set any status it likes.

---

## 8. Revisions and partial approval

> **Status: implemented (M1.8)** in `apps/api/src/domain/revisions.js`; persisted from M4/M5.

### Revision tree
- `parent_rfi_id` points to the **immediate predecessor** a revision was created from.
- `root_rfi_id` points to the original R0.
- All revisions share the serial.
- `revision` is unique across the tree: `max + 1` within the root, allocated under the package lock, numbered in chainage order when several are created at once.

```
R0 [10000,10500)  PARTLY_APPROVED (approved [10200,10300))
├── R1 [10000,10200)  PARTIAL_LEFTOVER → … REJECTED
│     └── R3 [10000,10200)  REJECTION_REVISION → … APPROVED
├── R2 [10300,10500)  PARTIAL_LEFTOVER → … APPROVED
│     └── R5 [10350,10450)  REVOCATION_REWORK
└── R4 [10200,10300)  REVOCATION_REWORK
```

- Every RFI row has its own status, version, lock row, approval segment and risk flags. **Branches evolve independently.**
- **Siblings are always disjoint, whatever their origin:**
  - leftovers lie outside the approved part
  - rework lies inside it
  - reworks come from revocations that are themselves disjoint (DB2)
  - a REJECTED parent has no other kinds of children

### Partial approval
1. The engineer gives one contiguous approved range that is a **proper** sub-range: a prefix, a suffix or a middle part, never the whole range.
2. One transaction then:
   - sets the RFI to PARTLY_APPROVED
   - inserts an approval segment
   - creates one revision per leftover piece (one or two), in DRAFT, carrying the reason
   - writes audit rows

Panel example: `[10000,10500)`, approve `[10000,10300)` → leftover R1 `[10300,10500)`, and WMM km = 0.300.

### Implemented functions
| Function | Behaviour |
|---|---|
| `formatRfiNumber({ packageCode, layerCode, serial, revision })` | `PKG-1/GSB/0042` for revision 0, `PKG-1/GSB/0042/R2` for revisions; the serial is padded to at least 4 digits and never truncated |
| `nextRevisionNumbers(maxRevisionInTree, count)` | `[max + 1, …, max + count]`: numbering continues from the highest revision in the **whole tree**, never "parent + 1" |
| `validatePartialApproval(rfiRange, approvedRange)` | `INVALID_RANGE` for a malformed range; `VALIDATION` when the approved part is outside the RFI or is the whole range |
| `splitLeftovers(rfiRange, approvedRange)` | 1 leftover for a prefix or suffix approval, 2 for a middle one, in chainage order |
| `planRevisionChildren({ parent, origin, maxRevisionInTree, … })` | describes the new DRAFT rows (no id yet): `PARTIAL_LEFTOVER` (one per leftover), `REJECTION_REVISION` (one, with the parent's range), `REVOCATION_REWORK` (one, exactly the revoked range, carrying `originRevocationId`) |

Whether the approved part is at risk is checked by `notAtRisk` (§9); "at most one revision per rejection" needs the existing children and is enforced by DB11 and the M4 service.

---

## 9. Layer and overlap rules

> **Status: implemented (M1.7)** in `apps/api/src/domain/rules/`.

Validation is a **rule pipeline**: an ordered list of pure functions `(context) → violations[]`. `runRules(rules, ctx)` runs **every** rule and returns all violations together, in rule order. Adding a rule, such as a curing time or a minimum length, means adding one function to a list; `runRules` never changes.

**Context:** `{ pkg, layers, layerId, range, rfiId?, asOf, segments, revocations, flags, rfis }`, holding all facts of one package. `runRules` validates its structure once and **throws** `VALIDATION` for a malformed context, because that's a programming error. A malformed requested `range` is a user error and is **reported** as a violation instead.

| Rule | Checks | Violation |
|---|---|---|
| `rangeInsidePackage` | the range is valid and inside `[pkg.startM, pkg.endM)` | `INVALID_RANGE`, or `RANGE_OUTSIDE_PACKAGE` naming the stretches outside |
| `lowerLayerCertified` | the layer directly below is **certified** over the whole range (bottom layer: no prerequisite) | `LAYER_NOT_CERTIFIED` with `{ layer, layerId, missing, atRisk }`; message e.g. *"GSB not approved on 10+500 to 10+700"*, plus *"GSB approval at risk on …"* when approved-but-flagged metres exist (sentences joined by ". ") |
| `notAtRisk` | no open risk flag of the RFI's **own** layer covers the range (§7 approve guard, BR-32, BR-52) | `AT_RISK` with `{ layer, atRisk }`, e.g. *"WMM is at risk on 10+100 to 10+300"* |
| `noOverlapOnLayer` | no overlap with the layer's effective approved coverage (at-risk metres included, revoked metres free) or with another open RFI of the layer; touching is allowed and the RFI is never compared with itself | one `OVERLAP` for approved work, then one per conflicting open RFI (chainage order, then id) |

**Rule sets (`RULESETS`):**
- `submit` = range → lower layer → not at risk → overlap
- `approve` = range → lower layer → not at risk (range = the RFI's range)
- `partialApprove` = range → lower layer → not at risk (range = the part being approved)

The lower layer and own-layer risk are re-checked at approval because a revocation can happen after submission. Stretches in messages are formatted with `formatRange` and listed in chainage order.

---

## 10. Progress, strip view, plan, stuck stretches

### Certified progress (no double subtraction)

> **Status: implemented (M1.6)** in `apps/api/src/domain/coverage.js`. Planned vs actual and stuck stretches below are **M7**.

For package P, layer L and time T (epoch milliseconds):

```
Approved_L(T)  = normalize( ⋃ (segment − its revocations with revoked_at ≤ T) )   over segments with approved_at ≤ T
Risk_L(T)      = normalize( ⋃ flag ranges with raised_at ≤ T and (resolved_at is null or resolved_at > T) )
Certified_L(T) = Approved_L(T) − Risk_L(T)
kmDone_L(T)    = totalLength(Certified_L(T)) / 1000
```

Overlapping flags are combined as a **union before subtracting**, and length is measured **once at the end**. The formula `approved_km − Σ revoked_km − Σ flagged_km` is forbidden. With three flags `[10100,10300)`, `[10300,10400)` and `[10100,10300)`, the union is 300 m, not 500 m (verified with `range_agg` in PostgreSQL 17).

The dashboard shows **approved**, **at-risk** and **certified** km side by side. Certified is the headline figure. **At-risk** means approved metres that are currently flagged (`Approved ∩ Risk`), so `approved = certified + at-risk`.

**As-of rules** (exactly as implemented): a fact counts when its timestamp is **≤ T**, so an approval, revocation or flag at exactly T counts at T. A flag is open while `resolvedAt` is absent or later than T, so a flag **resolved exactly at T is closed at T**. A revocation subtracts only from the segment it references (`segmentId`), never from another segment, which is why a re-approval counts in full (§11).

**Implemented functions** (all take `{ layerId, asOf, … }` plus the required fact lists, which must be passed explicitly and may be `[]`):

| Function | Result |
|---|---|
| `effectiveApproved({ layerId, asOf, segments, revocations })` | `Approved_L(T)` as normalized ranges |
| `openRisk({ layerId, asOf, flags })` | `Risk_L(T)` as normalized ranges |
| `certified(input)` | `Approved − Risk` |
| `progress(input)` | approved, at-risk and certified ranges, metres and kilometres |
| `kmDone(input)` | certified metres / 1000 |

The facts passed in must belong to **one package**; the layer is selected by `layerId`. Malformed facts are refused with `VALIDATION`: a revocation pointing to an unknown segment, on another layer or outside its segment, duplicate ids, timestamps that aren't whole non-negative milliseconds, or a flag resolved before it was raised. All interval maths is in integer metres; kilometres are derived only at the end.

### Strip view

> **Status: painting implemented (M1.10)** in `apps/api/src/domain/paint.js`; API in M7, SVG in M9.

`paintStrip({ pkg, layers, asOf, segments, revocations, flags, rfis })` returns one row per layer, bottom layer first. Each row covers exactly `[pkg.startM, pkg.endM)` with chainage-ordered, gap-free, non-overlapping half-open segments. Touching segments always differ in colour. `paintRanges(extent, rangesByStatus)` is the generic priority painter underneath.

**Priority, highest first (`STRIP_PRIORITY`):** **REVOKED > AT_RISK > APPROVED > UNDER_INSPECTION > REJECTED > NOT_STARTED.**
The specification (BR-43) puts REVOKED and AT_RISK in one tier without ordering them. Placing REVOKED first (a revocation is definitive, a flag provisional) was implemented in M1.10 and confirmed by the project owner ([DEC-09](DECISIONS.md#dec-09--strip-priority-revoked-before-at_risk)).

| Colour | A metre of layer L has it when… |
|---|---|
| REVOKED | a revocation (≤ T) removed approval **and nothing currently approves it again** (a re-approval shows APPROVED, BR-51) |
| AT_RISK | an open risk flag of L covers it (on approved work or on an open RFI) |
| APPROVED | it is in L's effective approved coverage |
| UNDER_INSPECTION | an open RFI of L (SUBMITTED, SCHEDULED, INSPECTED) covers it |
| REJECTED | a REJECTED RFI of L covers it |
| NOT_STARTED | none of the above; drafts reserve nothing |

A metre takes the first colour in the priority that applies.

**Limitation (OPEN):** REVOKED, AT_RISK and APPROVED come from timestamped facts and are exact for any past T. UNDER_INSPECTION and REJECTED use the **RFI statuses the caller supplies**. Since M2 the database records every status change in `rfi_status_history` (DB17), so M7/M9 can supply the statuses as of T for an exact past-date replay ([DEC-07](DECISIONS.md#dec-07--strip-classification-timing-d6)).

- Clicking a stretch calls `GET /packages/:id/rfis?layer=&from=&to=` (M7).
- A date picker replays history using the as-of functions (M9).

### Planned vs actual
- The project manager uploads monthly incremental planned km per layer for a package. A re-upload creates a new active version.
- Actual = `kmDone` at each month end, plus today.
- **Days behind** = today − the date the planned cumulative curve reached today's certified km (linear within a month). It is 0 if the layer is ahead.

### Stuck stretches (BR-41)
- **(a)** Metres where layer L is certified, the covering approval is more than 30 days old, and layer L+1 has **not started**.
  - "Started" means a live L+1 RFI (Submitted, Scheduled, Inspected, Approved, Partly approved) covers the metre.
  - Rejected, draft and revoked RFIs do not count.
  - The top layer is excluded.
- **(b)** RFIs in SUBMITTED or SCHEDULED for more than 48 calendar hours since submission.

---

## 11. Variant B: revocation and the at-risk cascade

> **Status: domain decisions implemented (M1.9)** in `apps/api/src/domain/cascade.js` and `invariants.js`; persisted and exposed in M6a/M6b. Every step of the worked cascade below is reproduced by `test/unit/domain/cascade.walkthrough.test.js`.

### Revoking a range
Revoking range X (one contiguous range within the RFI's effective approved range, with a reason and lab reference) does all of the following in **one locked transaction**:

1. Inserts revocation facts linked to the **specific approval segment**. The approval is never edited or deleted.
2. Sets the RFI to REVOKED if nothing approved remains, otherwise to PARTLY_APPROVED.
3. Creates a rework DRAFT revision for X.
4. Flags every **live** RFI (Submitted, Scheduled, Inspected, Approved, Partly approved) on **every layer above**, with exactly `X ∩ live range`. For an approved RFI, the live range is its effective approved range.
5. Auto-supersedes flags whose range is no longer live.
6. Writes audit rows for everything.

Drafts get no flags, because they are re-checked at submit. They **are** listed in the impact preview `GET /rfis/:id/revocation-impact` (M6a), which returns the flagged RFIs, `affectedDrafts` (with the reason their submission will be refused) and the km impact, before the engineer confirms.

**Implemented plan, `revocationImpact(input)`.** The input is the package state `{ layers, asOf, segments, revocations, flags, rfis }` plus `{ rfiId, range, revocationId, maxRevisionInTree, source?, sourceFlagId? }`. It writes nothing and returns a frozen plan that serves both the preview and the revocation:

| Field | Content |
|---|---|
| `revocation` | one revocation of the RFI's approval segment (`source` LAB_TEST or FLAG_RESOLUTION) |
| `rfiStatusAfter`, `fullyRevoked` | REVOKED if nothing approved remains, else PARTLY_APPROVED (feeds the state machine's `{ fullyRevoked }`) |
| `rework` | the REVOCATION_REWORK draft for exactly X, via `planRevisionChildren` |
| `flagsToRaise` | one flag **per contiguous piece** of `X ∩ live range`, for every live RFI on every layer above (layer nearest first, then chainage, then RFI id) |
| `flagsToResolve` | the revoked RFI's own open flags: the source flag → REVOKED; flags left with no live metres → SUPERSEDED |
| `affectedDrafts` | drafts above that overlap X, with the overlap and *"Submission will be refused until ⟨lower layer⟩ is re-certified on …"* |
| `kmImpactByLayer` | certified metres before and after, for the revoked layer and every layer above |

**Refusals:** X must be a valid range inside the RFI's approval segment (`INVALID_RANGE` or `VALIDATION`). Metres that are already revoked give `ALREADY_REVOKED`, e.g. *"GSB already revoked on 10+250 to 10+300"*. A flag-resolution revocation must lie inside its open source flag.

**One flag per piece:** an approved RFI whose approval already has a revoked hole inside X yields two flags for the same (RFI, revocation). The database stores exactly that: one `risk_flag` row per contiguous piece, with pieces of one (RFI, revocation) never overlapping or touching ([DEC-11](DECISIONS.md#dec-11--db14-risk-flag-uniqueness-versus-multi-piece-flags), resolved in M2).

### Ending a flag

| Resolution | How | Guard / effect |
|---|---|---|
| CLEARED | engineer, with a mandatory note | the **directly lower layer is certified over the entire affected range** (flag ∩ live range) |
| REVOKED | engineer; approved RFIs only | revokes the affected range, which cascades upward again |
| SUPERSEDED | automatic | the flagged RFI is rejected, the flagged part falls into a partial-approval leftover, or the range is no longer live |

- Flags on **open** RFIs cannot be resolved by REVOKE. They end through rejection, partial approval or eligible clearing.
- Re-approving a lower layer **never** clears upper flags automatically.
- Because `Certified_{L-1}` excludes layer L−1's own open flags, flags resolve **bottom-up** without any extra code.
- A flag that is only **partly** live stays open; it is superseded only when none of its metres are live. Rework approved inside such a flag is blocked by `notAtRisk` until an engineer clears it ([DEC-14](DECISIONS.md#dec-14--partly-live-flags-stay-open)).

**Implemented guards:**

| Function | Returns |
|---|---|
| `checkClearFlag({ …state, flagId, note })` | violations (empty means allowed): `VALIDATION` if the flag is not open or the note is blank; `CLEAR_GUARD` naming missing and at-risk stretches when the directly lower layer is not certified over the flag's live part, e.g. *"Cannot clear: WMM approval at risk on 10+300 to 10+400"*. All problems are returned together. |
| `checkResolveByRevoke({ …state, flagId })` | violations: `INVALID_TRANSITION` unless the flagged RFI is APPROVED or PARTLY_APPROVED; `VALIDATION` if the flag is not open or covers no approved metres |
| `flagRevocationRanges({ …state, flagId })` | the stretches a REVOKE resolution revokes (flag ∩ effective approval); usually one, two if the approval has a hole ([DEC-12](DECISIONS.md#dec-12--multi-piece-revoke-resolution), OPEN for M6a) |
| `supersededFlags(state)` | ids of open flags whose RFI is no longer live, or that cover no live metre |

### Revocation is permanent; re-approval is a new fact
A revoked stretch is approved again only through a new revision, a new inspection and a **new** approval segment. The original approval, its revocation and the new approval all remain. A revocation subtracts only from the segment it references, which is why the new approval counts in full.

### Invariants (property-tested)
- **I-Foundation:** for every live RFI X on layer L above the bottom, `liveRange(X) − Certified_{L−1} ⊆ openFlags(X)`.
- **I-Stack:** `Certified_L ⊆ Certified_{L−1}`. There is never certified WMM over uncertified GSB.

`invariants.js` checks these two plus structural rules that mirror planned database constraints:
- `NO_DOUBLE_REVOCATION` (DB2)
- `CHILD_WITHIN_PARENT` and `SIBLINGS_DISJOINT` (DB3, DB10)
- `REWORK_WITHIN_REVOCATION` (BR-22; see [DEC-13](DECISIONS.md#dec-13--rework-range-semantics))

Each check returns a frozen list of breaches (empty means it holds), and `checkInvariants` runs them all. A property test simulates random histories through the real rules and planners (about 5,000 steps per run) and requires every invariant to hold after every step.

### Worked cascade (PKG-1, ranges in metres, km certified)

| T | Event | GSB | WMM | DBM | BC |
|---|---|---|---|---|---|
| T1–T3 | G1 approved `[10000,10500)`; W1 approved `[10000,10500)`; D1 approved `[10000,10400)` | .500 | .500 | .400 | 0 |
| T4 | BC RFI B1 submitted `[10000,10400)` | .500 | .500 | .400 | 0 |
| T5 | Revoke G1 `[10100,10300)` → flags F1 (W1), F2 (D1), F3 (B1) | .300 | .300 | .200 | 0 |
| T6 | Revoke `[10250,10450)` refused (already revoked 10+250–10+300); revoke `[10300,10450)` → F4 (W1), F5 (D1 `[10300,10400)`), F6 (B1) | .150 | .150 | .100 | 0 |
| T7 | F1 resolved by REVOKE → V3 on W1; F7 (D1 `[10100,10300)`, duplicates F2), F8 (B1) | .150 | .150 | **.100** (union, not −.100) | 0 |
| T8 | B1 rejected → F3, F6, F8 superseded | .150 | .150 | .100 | 0 |
| T9 | F2 resolved by REVOKE → V4 on D1; F7 superseded | .150 | .150 | .100 | 0 |
| T10 | G1 rework R1 approved `[10100,10300)` (**re-approval**) | .350 | .150 | .100 | 0 |
| T11 | W1 rework approved `[10100,10300)` | .350 | .350 | .100 | 0 |
| T11′ | Clearing F5 refused: WMM not certified on 10+300–10+400 | | | | |
| T12 | G1 rework R2 approved `[10300,10450)` | .500 | .350 | .100 | 0 |
| T13 | F4 cleared (GSB certified ✓) | .500 | .500 | .100 | 0 |
| T14 | F5 cleared (WMM certified ✓) | .500 | .500 | .200 | 0 |

---

## 12. Historical progress

`kmDone_L(T)` uses only timestamped append-only facts and write-once resolution columns, never the current RFI status. Any past state is therefore reproducible exactly:

| as-of | GSB | WMM | DBM |
|---|---|---|---|
| T4 (before revocation) | .500 | .500 | .400 |
| T5 | .300 | .300 | .200 |
| T12 | .500 | .350 | .100 |
| T13 | .500 | .500 | .100 |

Resolving a flag later never changes earlier answers. The same function powers the planned-vs-actual chart, "km done as on any past date", and the strip-view history replay.

---

## 13. Transactions and concurrency

> **Status: helpers implemented (M2)** in `apps/api/src/db/transactions.js`, with `client.js`, `errors.js` and `audit.js`. Commands that use them arrive in M4+.

Every write to RFI or coverage data goes through **`runPackageCommand(prisma, { packageId, actor, now, requestId }, fn)`**:

```
BEGIN (READ COMMITTED)
  SET LOCAL lock_timeout = '5s'
  set_config('roadtrack.actor_id' | 'roadtrack.command_at' | 'roadtrack.request_id', …, true)
  SELECT pg_advisory_xact_lock_shared(0, 0)     -- config lock (shared)
  SELECT pg_advisory_xact_lock(1, packageId)    -- package lock (exclusive)
  fn(tx):  (M4+) SELECT … FROM rfi WHERE id = $1 FOR UPDATE; compare version
           domain checks → writes → audit (writeAudit) → version + 1
COMMIT    -- deferred checks DB18 and DB19 run here
```

There are three helpers, each used for one kind of access:

| Helper | Use for | Transaction |
|---|---|---|
| `runPackageCommand` | every write to one package's RFIs, facts, flags or counters | READ COMMITTED; config lock shared, package lock exclusive; command context set |
| `runSnapshotRead` | dashboards and read models that read several fact tables (progress, strip, planned vs actual, stuck, impact preview) | REPEATABLE READ, `SET TRANSACTION READ ONLY` as the first statement: all queries see one snapshot, take no locks, never block a command |
| `runConfigCommand` | admin changes to layers, packages and assignments | READ COMMITTED; config lock **exclusive**: waits for running commands and blocks new ones |

- **Command context.** `roadtrack.actor_id`, `roadtrack.command_at` (the command clock, ISO-8601) and `roadtrack.request_id` are transaction-local settings. The status-history trigger reads them (DB17); a status change without them is refused (RT008).
- **Errors.** Every error, whether from `fn` or from COMMIT, goes through `mapDbError` (§16), and the transaction is rolled back. Nesting is refused: it could take a second package lock and break the lock order.
- **Limits.** `maxWait` 5 s for a pooled connection; an interactive-transaction `timeout` of 30 s, covering two lock waits plus the work.
- **UTC.** `createPrisma` pins every session to UTC. Prisma's pg adapter sends DateTimes without an offset, and a server in another time zone would otherwise store shifted instants. The pin is merged into the URL's own `options` parameter (`db/connection.js`), because `pg` lets a URL `options` value replace one passed in the config; that bug was found and fixed in M3.

| Design point | Reason |
|---|---|
| Package-level lock, not just a row lock | The layer and overlap rules read *other* rows. Row locks alone allow write skew (two overlapping submissions both seeing "no conflict"). |
| Integer package IDs as lock keys | Exact keys, no hash collisions |
| Fixed lock order (config shared → one package → rows) | No deadlocks. No operation locks two packages. |
| `rfi.package_id` is immutable | Reading it before taking the lock is safe |
| Optimistic `version` | Produces the user-facing message: *"Already approved by Eng. Rao at 14:02:11"* (409 STALE_RFI) |
| `lock_timeout` 5 s | 503 BUSY_RETRY with a clear message instead of hanging |
| DB7 lock-assertion trigger | The database refuses coverage writes made without the lock |
| Admin layer/package changes take the config lock exclusively | Rule changes never interleave with commands |
| Dashboards use `runSnapshotRead` (REPEATABLE READ, READ ONLY) | All fact tables come from one consistent snapshot |

Operations that take the package lock: create/edit draft, submit, schedule, inspect, approve, partial approve, reject, revise, revoke, flag clear, flag revoke. Plan upload does not change coverage and relies on its partial unique index instead.

**Validated implementation details:**
- `pg_advisory_xact_lock` returns `void`, which Prisma 7's pg adapter cannot deserialize through `$queryRaw`. Lock calls use `$executeRaw`.
- Two-key advisory locks appear in `pg_locks` as `classid = k1, objid = k2, objsubid = 2`. The DB7 trigger relies on this.

**Proven by the integration suite** (`transactions.test.js`, `concurrency.test.js`, real PostgreSQL, no fixed sleeps; waiting is detected by polling `pg_locks` for the ungranted lock):
- Two commands on one package run strictly one after the other; commands on different packages do not block each other.
- A lock wait over 5 s becomes 503 `BUSY_RETRY` (SQLSTATE 55P03), and nothing is written.
- Two overlapping submissions racing on one layer: exactly one succeeds. The other gets 409 `OVERLAP` from DB1, or from DB6 when the first was an approval.
- A failure inside `fn` or at COMMIT (a deferred check) leaves no partial rows, no audit rows and no history rows.
- A snapshot read keeps seeing its first snapshot while another transaction commits.
- A config command and package commands exclude each other.
- A write outside a command is refused by DB7.

---

## 14. Immutable audit history

> **Status: tables, immutability triggers, grants and the `writeAudit` helper implemented (M2); every command writes audit rows from M4.**

- Audit rows are written by the application **inside the same transaction** as the change, through one helper (`writeAudit(tx, { entityType, entityId, action, actor, oldValue, newValue, reason, requestId, at })`). The application knows the actor, role, reason and request ID; a database trigger would see only rows.
- RFI status transitions are additionally recorded **by the database** in `rfi_status_history` (DB17), so the past status of every RFI can be rebuilt for as-of strip views (DEC-07).
- Immutability is enforced **by the database**: a trigger rejects UPDATE, DELETE and TRUNCATE, and the application role has INSERT/SELECT only.
- The domain facts (`approval_segment`, `revocation`, RFI revisions) are append-only too, so history is built into the data model, not only into the log.

---

## 15. Security

> **Status: implemented (M3).**
> - **Code:** `apps/api/src/auth/`, `src/middleware/{auth,requestSecurity}.js`, `src/routes/auth.js`, `src/config/env.js`.
> - **Tests:** the security suite in `apps/api/test/{unit,integration}/auth`.
> - **Since M0:** helmet security headers, a 100 kb JSON body limit, request ids, and a central error handler that never leaks internal details.

| Area | Decision |
|---|---|
| Passwords | bcrypt, cost 12 (`bcryptjs`). Failed logins are rate-limited (in memory, 15-minute window: 5 per e-mail and 20 per IP) → 429 `RATE_LIMITED` with `Retry-After`. Unknown e-mail, inactive account and wrong password get the same 401 `INVALID_CREDENTIALS` and the same bcrypt work ([DEC-28](DECISIONS.md#dec-28--session-validation-logout-and-login-hardening)). |
| Session | JWT, HS256 only (`alg: none` and other algorithms refused), 8-hour expiry. Claims are exactly `sub, role, tv, jti` (plus `iat`, `exp`). The secret is `JWT_SECRET`, at least 32 bytes. |
| Cookie | `__Host-rt_session` in production, `rt_session` on plain http in development. HttpOnly, SameSite=Strict, Path=/, Max-Age 8 h, Secure in production ([DEC-27](DECISIONS.md#dec-27--cookies-origins-and-secret-rules)). |
| Session check | On **every** request the user row is re-read. The session is valid only if the user exists and is active, the role equals the token's role, and `token_version` equals `tv`. Otherwise the request is treated as signed out: protected routes return 401 `UNAUTHENTICATED` and clear the cookie. |
| Revocation of sessions | Logout increments `token_version`, which ends **all** of that user's sessions; it is audited (`auth.logout`). Successful logins are audited (`auth.login`). |
| CSRF | Four layers, all on every write (any method other than GET/HEAD/OPTIONS), **including login**: (1) SameSite=Strict cookies; (2) an Origin/Referer allowlist (`ALLOWED_ORIGINS`): a write with neither header, or with `Origin: null`, is refused (403 `ORIGIN_NOT_ALLOWED`); (3) a signed double-submit `X-CSRF-Token`, bound to the session (403 `CSRF_TOKEN_INVALID`; [DEC-26](DECISIONS.md#dec-26--csrf-token-design)); (4) JSON-only writes (415 `UNSUPPORTED_MEDIA_TYPE`) |
| CORS | Not needed: the SPA and API are served from one origin (nginx; Vite proxies in development). No CORS headers are sent. |
| Authorisation | Authentication decides **who**: `req.session` with the user and a domain **actor** `{ id, role, companyId, packageIds }` built from the database, never from the request. Authorisation decides **what**: `requireRole` for role-only routes; `domain/access.js` for package scope (contractors their company's packages, engineers their assigned packages, project managers and admins all, [DEC-29](DECISIONS.md#dec-29--package-visibility-and-read-endpoints-in-m3)); the state machine for RFI actions (M4). Out-of-scope resources return **404**, identical to "does not exist" |
| Input | Zod `.strict()` on body and params (`lib/validate.js`): unknown fields give 400 `VALIDATION`, so clients can never set `role`, `status`, `version` or `approved_by` |
| Hardening | helmet (CSP, HSTS in production), JSON size limit, `Cache-Control: no-store` on auth responses, central error handler without stack traces, pino logs with request IDs; cookies, `Authorization` and `X-CSRF-Token` are redacted from logs |
| Production guard | The API refuses to start with `NODE_ENV=production` and a short, default, placeholder or low-variety `JWT_SECRET`, or without https `ALLOWED_ORIGINS`. The seed refuses production. The development clock override (M7) must only be registered outside production. |

### Request pipeline (`apps/api/src/app.js`)

```
requestId → pino → helmet → GET /health
→ originCheck (writes: Origin/Referer allowlist)          403 ORIGIN_NOT_ALLOWED
→ jsonOnly    (writes: Content-Type application/json)     415 UNSUPPORTED_MEDIA_TYPE
→ express.json (100 kb)                                   400 INVALID_JSON / 413
→ sessionContext (cookie → JWT verify → user row re-check → req.session or null)
→ csrfCheck   (writes: header = cookie, MAC valid for session jti or "anonymous")   403 CSRF_TOKEN_INVALID
→ routes (/auth, /packages; requireAuth → 401 UNAUTHENTICATED, requireRole → 403 FORBIDDEN_ROLE)
→ 404 → error envelope
```

### Sign-in flow

1. `GET /api/v1/auth/csrf` returns `{ csrfToken }` and sets the HttpOnly CSRF cookie. Signed out, the token is bound to `anonymous`.
2. `POST /api/v1/auth/login` with `{ email, password }`, the `X-CSRF-Token` header and a JSON body. The response is `{ user, csrfToken, expiresAt }`:
   - it sets the session cookie;
   - it rotates the CSRF token, binding it to the new session's `jti`;
   - `user` is `{ id, email, name, role, companyId, packageIds }`, never the hash or token version.
3. `GET /api/v1/auth/me` returns `{ user }`, or 401.
4. `POST /api/v1/auth/logout` (with the CSRF header):
   - increments `token_version`, so every session of the user ends;
   - clears the session cookie;
   - returns a new anonymous `{ csrfToken }`.

The SPA client (`apps/web/src/lib/apiClient.js`) keeps the CSRF token in memory and never sees the JWT. If a write is refused with `CSRF_TOKEN_INVALID`, it fetches a fresh token and retries the write once.

### Configuration

| Variable | Rule |
|---|---|
| `JWT_SECRET` | required; ≥ 32 bytes; in production not a repository default or placeholder, and ≥ 12 distinct characters |
| `ALLOWED_ORIGINS` | comma-separated origins; default `http://localhost:8080,http://localhost:5173` outside production; required and https-only in production |
| `NODE_ENV` | `production` enables `__Host-` cookies, Secure and the guards above |

---

## 16. API design (`/api/v1`)

> **Status: implemented** (M0–M9). Route files: `apps/api/src/routes/`. Command semantics: [DEC-31](DECISIONS.md#dec-31--rfi-command-semantics-m4); admin: [DEC-36](DECISIONS.md#dec-36--admin-setup-api-m8).

```
GET  /health
GET  /auth/csrf · POST /auth/login · POST /auth/logout · GET /auth/me
GET  /packages · GET /packages/:id   (scoped: out of scope = 404)
GET  /layers
GET  /rfis?packageId&layerId&status&from&to · GET /rfis/:id   (includes allowedActions, revisions, timeline)
POST /rfis · PATCH /rfis/:id (DRAFT only)
POST /rfis/:id/{submit|schedule|inspect|approve|reject|partial-approve|revise|revoke}
GET  /rfis/:id/revocation-impact?from&to
GET  /risk-flags?packageId&open · GET /risk-flags/:id · POST /risk-flags/:id/{clear|revoke}
GET  /packages/:id/{progress|strip|planned-vs-actual|stuck}?asOf=
POST /packages/:id/plans · GET /packages/:id/plans
GET  /audit?entityType&entityId&…
Admin: /admin/{users,companies,projects,packages,layers} · PUT /admin/layers/order
       · PUT /admin/packages/:id/engineers · (development only) GET/POST /admin/clock
```

Every command body carries `expectedVersion`. Error format: `{ "error": { "code", "message", "details" } }`.

| Status | Codes |
|---|---|
| 400 | VALIDATION, INVALID_JSON, INVALID_CHAINAGE, INVALID_RANGE, REASON_REQUIRED, LAB_REF_REQUIRED |
| 401 | UNAUTHENTICATED (no valid session), INVALID_CREDENTIALS (failed login) |
| 403 | FORBIDDEN_ROLE, ORIGIN_NOT_ALLOWED, CSRF_TOKEN_INVALID |
| 404 | NOT_FOUND; a domain FORBIDDEN_SCOPE is answered as NOT_FOUND (BR-61) |
| 409 | INVALID_TRANSITION, STALE_RFI, OVERLAP, CONFLICT (unique key already used) |
| 413 | PAYLOAD_TOO_LARGE |
| 415 | UNSUPPORTED_MEDIA_TYPE (write without a JSON body) |
| 422 | RANGE_OUTSIDE_PACKAGE, LAYER_NOT_CERTIFIED, AT_RISK, ALREADY_REVOKED, CLEAR_GUARD |
| 429 | RATE_LIMITED (with `Retry-After`) |
| 500 | INTERNAL (also for any unknown code) |
| 503 | BUSY_RETRY (lock timeout, SQLSTATE 55P03) |

All codes are defined in `ERROR_CODES` (`packages/shared/src/enums.js`). Their statuses are defined in one place, `apps/api/src/lib/httpStatus.js` ([DEC-15](DECISIONS.md#dec-15--http-status-for-domain-codes), decided in M3). Domain errors carry no HTTP status: the error handler looks it up.

**Database errors** (`apps/api/src/db/errors.js`, `mapDbError`).

Where the SQLSTATE comes from:
- Prisma model queries raise P2002, P2003, P2034 or P2039; raw SQL raises P2010. In all of these the SQLSTATE is at `e.meta.driverAdapterError.cause.originalCode`.
- Failures at COMMIT (the deferred checks) arrive as a bare `DriverAdapterError`, with the SQLSTATE at `e.cause.originalCode`.
- Exclusion and check violations carry no constraint field, so the constraint name is read from the PostgreSQL message.

| SQLSTATE | Meaning | Maps to |
|---|---|---|
| 55P03, 40001, 40P01, Prisma P2028 | lock timeout, serialization failure, deadlock, transaction wait or timeout | 503 BUSY_RETRY |
| RT002 (DB5), RT003 (DB6), 23P01 on `rfi_open_no_overlap` and other exclusions | overlap with approved coverage or open RFIs | 409 OVERLAP |
| 23P01 on `revocation_no_double` (DB2) | concurrent double revocation | 409 ALREADY_REVOKED |
| 23P01 on `rfi_one_revision_per_rejection` / `rfi_one_rework_per_revocation`, 23505 on `approval_segment_rfi_id_key` | a second revision, rework or approval | 409 INVALID_TRANSITION |
| 23505 on any other unique key | a duplicate e-mail, code or name | 409 CONFLICT (`details.field` for known keys) |
| RT001 lock not held, RT004 containment, RT005 relationship, RT006 status rule, RT007 invariant at commit, RT008 missing command context, RT009 status vs facts, RT010 append-only, RT011 flag write-once, RT012 RFI identity or frozen range, RT013 frozen layer order or company kind; any other database error | a programming error: the application checks first | 500 INTERNAL (generic message, original kept as `cause` for the log) |

Non-database errors are returned unchanged.

`ALREADY_REVOKED` is 422 when the application's own check (`revocationImpact`) refuses a request. The 409 above only arises when two revocations race and the database backstop decides.

Other unique violations (for example a duplicate e-mail) are 409 `CONFLICT`, with `details.field` for known keys ([DEC-15](DECISIONS.md#dec-15--http-status-for-domain-codes)). A reversed range (start > end) fails with SQLSTATE 22000 when the generated `int4range` column is computed, before any CHECK; requests are validated by Zod before reaching the database.

---

## 17. Testing strategy

The table is the plan; every level in it is implemented. "What exists" below lists the suites by milestone, and the README has the measured results of the final M10 run.

| Level | Tooling | Covers |
|---|---|---|
| Domain unit | Vitest, fast-check | chainage algebra (touching, nested, unsorted, gaps, duplicates); state machine (table-driven over every status × action × role); rule pipeline messages; partial split (prefix, suffix, middle); cascade targets; clear guard; auto-supersede; paint priority; days behind; as-of table |
| Property | fast-check | `length(A − B) = length(A) − length(A ∩ B)`; certified km between 0 and approved km; invariants I-Foundation and I-Stack under random command sequences |
| Integration | Supertest + real PostgreSQL 17 | the panel scenario; the full Variant B walkthrough; re-approval; repeated revocation; revision tree; RBAC/scope; Zod strictness |
| Concurrency | parallel requests, repeated | two approvals (one 200, one 409); overlapping submissions; submit vs revoke; approve vs revoke; double revoke; clear vs revoke; admin change vs submit; sibling revisions in parallel; 200-command stress run checking invariants |
| Database backstop | raw SQL | each DB1–DB15 rule rejects violations even when the application is bypassed |
| Security | Supertest | cookie flags; missing or wrong CSRF token; foreign Origin; CORS preflight; expired, tampered or `alg:none` JWT; stale `token_version`; non-JSON writes |
| Frontend | Vitest + Testing Library | chainage input; buttons follow `allowedActions`; 409 handling |

Integration tests run against PostgreSQL 17 in GitHub Actions. Locally they run only when a database URL is explicitly configured, and are skipped otherwise.

### What exists today (M0–M2)
- **Unit tests** for every shared and domain module, **table-driven** where the input space is enumerable (the state machine is tested for every status × action × actor).
- **Property tests** (fast-check) compare results with independent per-metre models: interval algebra, certified coverage, the layer, overlap and risk rules, strip colours, and partial splits. A Variant B simulation runs random histories of approvals, revocations, clears and rejections through the real rules and planners, checking every invariant after every step.
- **Worked examples as tests:** the §11 cascade (T1–T14), the §12 as-of table and the panel steps 1–3, all at domain level.
- **API:** app-level tests (health, errors, headers); unit tests of the database error mapper and helper input validation (`test/unit/db`, no database needed).
- **Database (M2), against real PostgreSQL 17** (`test/integration/db`):
  - **backstop suite `constraints.*` and `grants`:** every rule DB1–DB19, each with an accepted and a refused case asserting the exact SQLSTATE and constraint;
  - **`transactions` and `concurrency`:** the §13 helpers, races and the lock timeout;
  - **`seed`:** run twice, with identical tables afterwards;
  - **`crosscheck.*`:** the §11 worked cascade replayed in PostgreSQL, plus a randomized property comparing SQL coverage and invariants with `coverage.js` / `invariants.js` and checking that the database refuses exactly the writes the domain considers invalid.
- **Integration harness:** `npm run test:integration` migrates a template database once per run with `prisma migrate deploy` (the Docker and CI path) and gives each test file its own clone ([DEC-25](DECISIONS.md#dec-25--integration-test-databases)).
- **Authentication and request security (M3):** unit tests for tokens, CSRF, cookies, the rate limiter, passwords, configuration, middleware, the status table and validation; and PostgreSQL integration tests in `test/integration/auth`, run as the least-privilege role. They cover login, session checks (expiry, signature, `alg: none`, claims, `token_version`, role change, deactivation), logout (all sessions end), CSRF and origin refusals, 415, cookie attributes in development and production, rate limiting, roles and scope for every seeded user, the audit rows, `no-store`, 409 `CONFLICT`, and a database outage.
- **RFI, Variant B and reports (M4–M7), against PostgreSQL 17** (`test/integration/rfi`, `admin`, `audit`): every command with role, scope, status and stale-version refusals; the panel scenario (refusal text, 0.300 km, two simultaneous approvals); partial approval; revocation, cascade and impact preview; flag clearing and revoke resolution; the full Variant B walkthrough (T1–T15 and the §12 as-of table) through the HTTP API; strip, plans, planned vs actual, stuck stretches and the development clock; admin setup; the audit viewer.
- **Web (M8–M9):** Testing Library suites against a fake server for sign-in, the RFI flows (buttons from `allowedActions`, partial approval, the 409 message), admin, dashboard, strip, risk flags, revocation preview and audit; the API client (CSRF handling, retry, error envelope); a guard that the running jsdom is the pinned version (DEC-19).
- **Real browser (M10):** Chromium via Playwright with an axe WCAG 2.1 AA scan of every screen, keyboard-only sign-in, a 390 px overflow check, and the recorded end-to-end demo (`docs/DEMO.md`). These scripts are review tooling, not part of the CI suite.

### Commands
| Command | Runs |
|---|---|
| `npm test` | unit tests of every workspace (shared, api, web); no coverage |
| `npm run test:coverage` | unit tests of shared and api **with the coverage gate** (fails below the thresholds) |
| `npm run test:integration` | API and database integration tests; runs only when `TEST_DATABASE_URL` is set (a role that may create databases; CI sets it and requires it) |
| `npm run db:migrate -w @roadtrack/api` | `prisma migrate deploy` with `DATABASE_URL` (schema owner) |
| `npm run db:drift -w @roadtrack/api` | fails if the migrated database and `schema.prisma` differ |
| `npm run db:seed -w @roadtrack/api` | idempotent development seed (`SEED_DATABASE_URL`, else `DATABASE_URL`); refuses `NODE_ENV=production` |
| `npm run db:generate -w @roadtrack/api` | generates the Prisma client (needed before running the API or integration tests) |
| `npm run build` | production build of the web app |
| `npm run lint` / `npm run format:check` | ESLint / Prettier |
| `npm run check` | lint + format check + `npm test` + build (the local pre-push check) |

### Coverage gate
Configured in `apps/api/vitest.config.js` and `packages/shared/vitest.config.js`, measured with `@vitest/coverage-v8`. **Scope:** all of `apps/api/src/domain/` and `packages/shared/src/`, with no exclusions. Code outside `domain/` (HTTP, configuration, database) is covered by the app and integration tests.

| Metric | Required | API domain (b9ece28) | Shared (b9ece28) |
|---|---:|---:|---:|
| Statements | 100% | 100% | 100% |
| Lines | 100% | 100% | 100% |
| Functions | 100% | 100% | 100% |
| Branches | 95% | 99.62% (534/536) | 100% |

The two uncovered API branches are the final "equal ids" fallbacks of two order tie-breakers (`cascade.js` and `rules/noOverlapOnLayer.js`). They are unreachable because RFI ids are checked to be unique, and they are kept as defensive code. Coverage is identical between runs: no function depends on random property cases to be covered. CI enforces the gate (§20).

---

## 18. Frontend architecture

> **Status: implemented** (M8–M9, [DEC-37](DECISIONS.md#dec-37--web-application-structure-m8), [DEC-38](DECISIONS.md#dec-38--audit-viewer-and-the-m9-screens)); reviewed in a real browser in M10 ([DEC-40](DECISIONS.md#dec-40--final-verification-findings-m10)).

- **Libraries:** React Router 7 (role-guarded routes), TanStack Query 5 (server state, invalidation, refetch after 409), Tailwind CSS 4. Forms are plain controlled components validated with the shared chainage parser; the server is the authority. Charts and the strip view are hand-written SVG (no chart library), each with a "Show as a table" alternative.
- **Public pages:** `/` is a landing page (the problem, the six layers, the workflow, progress, Variant B, roles and demo access) that renders without waiting for the session check and sends a signed-in user on to `/home`; `/login` offers one-click demo accounts that fill in the e-mail and the demo password for the host (local or live). Everything else sits behind the role-guarded shell, whose home is `/home`.
- **Folders:** `apps/web/src/features/{landing,auth,rfis,admin,dashboard,strip,flags,audit,reports}`, each with its own pages, components and API hooks; `components/` for shared UI and `lib/` for the API client (CSRF handling), formatting (IST) and query helpers.
- **Accessibility:** a skip link, labelled form fields, visible focus, keyboard-operable strip segments, `aria-live` status messages; every screen passes an axe WCAG 2.1 AA scan with no violations (M10), and no screen scrolls sideways at 390 px.
- **Screens by role:**
  - **Contractor:** RFI list, create/edit with a chainage mask and live preview of lower-layer coverage, revise.
  - **Engineer:** inspection queue, RFI detail with actions, partial-approval range picker, revoke dialog with impact preview, risk flags.
  - **Project manager:** dashboard (approved / at-risk / certified km), planned vs actual, strip view with date replay, stuck stretches, plan upload.
  - **Admin:** users, packages, layers.
- **Principle:** the UI is a client of the rules, never their owner. Buttons come from `allowedActions`, and errors show the server's message.

---

## 19. Deployment

```
docker compose up --build
  db       postgres:17.12-alpine3.24 · named volume · healthcheck (pg_isready)
  migrate  one-shot (Dockerfile target "migrate"): prisma migrate deploy as the schema owner,
           then the idempotent seed as roadtrack_app; waits for db healthy        (M2)
  api      node:22.23.5-alpine3.24 (target "runtime") · non-root · production deps + generated client
           · starts only after migrate exits 0 · healthcheck GET /api/v1/health
  web      multi-stage Vite build → nginx:1.30.8-alpine3.24 · serves the SPA · proxies /api → api
```

Images are pinned by tag **and** digest in `docker-compose.yml` and the Dockerfiles. Configuration variables are documented in `.env.example`; `.env` files are never committed.

- Single origin on `http://localhost:8080`.
- `docker/postgres/initdb` creates the least-privilege application role and the test database on first initialisation. Reset with `docker compose down -v`.
- Containers run with `TZ=UTC`, and IST is applied only for display.
- Compose provides **development-only** defaults so one command works. Production requires real secrets and fails fast without them.
- **A failed migration or seed stops the stack:** `api` depends on `migrate` with `condition: service_completed_successfully`, so `docker compose up --wait` fails instead of starting on a half-built database.
- The seed (`apps/api/src/db/seed.js`, data in `seedData.js`) writes through the same helpers as the API:
  - reference data under `runConfigCommand`; RFI steps under `runPackageCommand`;
  - an audit row for every change, and status history from the trigger.
- **Seed contents.** Idempotent by natural keys, with deterministic contents and timestamps:
  - fictional companies, one project, PKG-1 and PKG-2, the six layers;
  - seven users: admin, project manager, three engineers and two contractors (`…@roadtrack.local`), with engineer assignments;
  - the panel baseline on PKG-1: Embankment and Subgrade approved on 10+000–11+000, GSB approved on 10+000–10+500 and 10+700–11+000;
  - with `SEED_DEMO=true` (the Compose default, [DEC-39](DECISIONS.md#dec-39--demo-data-for-the-one-command-start-m10)) a demo story: a full layer stack on PKG-2 with a revoked GSB stretch (at-risk WMM, DBM and BC, a rework draft), a BC RFI waiting for inspection, stuck stretches, and monthly plans for both packages.
- **Hosted deployment** (live at https://roadtrack-rfi-management.vercel.app): Vercel serves the SPA and rewrites `/api/*` to the API on Render, which connects to Neon PostgreSQL 17 as `roadtrack_app` ([`DEPLOYMENT.md`](DEPLOYMENT.md), [`vercel.json`](../vercel.json)). The browser still sees one origin, so the cookie and CSRF design is unchanged. `TRUST_PROXY=2` there (Vercel and Render hops; default: the nginx hop).
- **Seed passwords** are bcrypt (cost 12) of `SEED_USER_PASSWORD` (development default `roadtrack-dev-only`). The seed refuses to run with `NODE_ENV=production`.
- `.gitattributes` forces LF so shell scripts work in Linux containers from a Windows checkout.

---

## 20. Engineering workflow

The project uses a **main-only** workflow, suited to a single owner delivering in milestones. Work happens directly on `main`.

1. **Before starting:** `git fetch origin` and make sure local `main` matches `origin/main` and the working tree is clean.
2. **While working:** small, focused steps, with tests in the same commit as the code they cover.
3. **Before committing:** run the relevant checks (`npm run check`, plus `npm run test:coverage` when domain code changes). A change is not described as tested unless its tests actually ran.
4. **Commit messages:** Conventional Commits (`feat(api): …`, `fix(api): …`, `test: …`, `docs: …`, `ci: …`, `chore: …`). Author and committer are verified to be the project owner. A repository-local `commit-msg` hook rejects AI co-author trailers, and messages carry no AI attribution.
5. **Push** normally: `git push origin main`. **Never force-push**; history on `main` is never rewritten.
6. **Verify CI:** on GitHub, open **Actions** and check that the run for the pushed commit is green. A milestone is complete only when CI is green on `main`.

Never committed: `.env` files, secrets, the assignment PDF, coverage reports and build output (`.gitignore`).

### CI (`.github/workflows/ci.yml`)

| Job | What it does |
|---|---|
| **Lint, format, unit tests and build** | `npm ci` → lint → format check → **`npm run test:coverage`** (shared and api unit tests with the coverage gate) → web unit tests → upload of the coverage reports as the `domain-coverage` artifact (also on failure, kept 14 days) → web build |
| **API integration tests (PostgreSQL 17)** | against a PostgreSQL 17.12 service: `db:generate` → `db:migrate` on a fresh database → **`db:drift`** (fails on any difference) → **seed twice** → `npm run test:integration` (template migrated again with `prisma migrate deploy`; backstop, concurrency, seed and cross-check suites). `REQUIRE_INTEGRATION_DB=true` makes a missing database fail instead of skipping |
| **Docker Compose smoke test** | `docker compose up --build --wait` from a clean volume, then checks: health through nginx (`status: ok`, `db: ok`), the SPA and its route fallback, the API error envelope, the database init script, **the `migrate` job exited 0, 3 migrations applied, seed data present, re-running `migrate` changes nothing, and `roadtrack_app` cannot UPDATE `audit_log`**; prints logs on failure and always tears down |

Actions are pinned to commit SHAs, and the workflow has read-only permissions. **Triggers:** pushes and pull requests to `main` only ([DEC-16](DECISIONS.md#dec-16--leftover-ci-triggers), M2.1).

*History:* M0 was developed on `feature/m0-foundation` under an earlier `main`/`develop`/pull-request model and then fast-forwarded into `main`. The workflow was simplified to the main-only model above after M0.

---

## 21. Business rules (definitive)

### Chainage
- **BR-01** Chainage is stored in integer metres and displayed as `km+mmm`. Text input must match `km+mmm` exactly as defined in §6 (D5). Ranges are half-open `[from, to)`; touching ranges do not overlap; minimum length is 1 m.
- **BR-02** Every package covers exactly `0+000`–`20+000`. An RFI range must lie inside its package.

### State machine
- **BR-10** Transitions are exactly those in §7, and only by the listed role. Anything else gets 409 with the reason (or 403 for the wrong role), whatever the client sends.
- **BR-11** Contractors edit only DRAFT RFIs. The range is frozen from submission.
- **BR-12** Rejection and partial approval require a reason. Revocation requires a reason and a lab test reference.
- **BR-13** Any engineer assigned to the package may act. Concurrent actions produce exactly one success; the others get 409 *"Already ⟨status⟩ by ⟨name⟩ at ⟨time⟩"*.

### Revisions
- **BR-20** Revisions are new RFI rows: same serial, `revision = max in tree + 1`, `parent_rfi_id` = immediate predecessor, created in DRAFT. Older revisions are frozen. Number format: `PKG-1/GSB/0042` (R0), `/R1`, `/R2`, …
- **BR-21** Revisions arise from three things: the contractor revising a REJECTED RFI, partial-approval leftovers, and revocation rework (always created automatically).
- **BR-22** A revision may shrink its parent's range but never extend beyond it. Sibling revisions always have pairwise disjoint ranges. Per origin:
  - REJECTION_REVISION: at most one per REJECTED parent.
  - PARTIAL_LEFTOVER: one or two per PARTLY_APPROVED parent, together covering exactly parent range − approved range.
  - REVOCATION_REWORK: exactly one per revocation, covering exactly the revoked range.

### Layer and overlap rules
- **BR-30** Submit, approve and partial approve require the lower layer to be **certified** over the whole range or approved part. The error names each missing or at-risk stretch. The bottom layer has no prerequisite.
- **BR-31** On one layer, open RFIs (Submitted, Scheduled, Inspected) may not overlap each other or the effective approved coverage. Drafts reserve nothing, and revoked metres become free.
- **BR-32** Partial approval approves one contiguous **proper** sub-range (a prefix, suffix or middle part, never the whole range). None of it may be at risk.

### Progress and reporting
- **BR-40** Certified = normalize(approved segments − their revocations) − normalize(open flags). Measured once. Lengths are never subtracted directly. Approved, at-risk and certified km are all shown.
- **BR-41** Stuck stretches are defined as in §10. Rejected RFIs are not evidence that the next layer has started.
- **BR-42** Plans are monthly incremental km per layer per package, versioned. Days behind is defined as in §10.
- **BR-43** Strip-view priority is REVOKED/AT_RISK > APPROVED > UNDER_INSPECTION > REJECTED > NOT_STARTED. The shared tier is ordered REVOKED before AT_RISK (DEC-09, confirmed by the owner); re-approved metres show APPROVED. Clicking a stretch lists the RFIs overlapping it.
- **BR-44** Any progress figure can be recomputed as of any past time from append-only facts.

### Variant B
- **BR-50** Revoking range X writes revocation facts, sets the RFI to REVOKED or PARTLY_APPROVED, creates a rework draft, and flags every **live** upper-layer RFI on every layer above with `X ∩ live range` (one flag per contiguous piece). Drafts are not flagged but are listed in the impact preview.
- **BR-51** Revocations are permanent. Re-approval requires a new revision, a new inspection and a new approval segment.
- **BR-52** Flags combine as a union. They block approval and new submissions on their metres and exclude those metres from certified km.
- **BR-53** CLEARED: allowed only when the directly lower layer is certified over the entire affected range. A note is required, and the action is audited.
- **BR-54** REVOKED: approved RFIs only. It cascades upward. Flags on open RFIs end only by rejection, partial approval or eligible clearing.
- **BR-55** SUPERSEDED is automatic, as described in §11.
- **BR-56** Re-approving a lower layer never clears upper flags automatically.

### Audit, security and operations
- **BR-60** Every change writes an audit row (who, role, what, old, new, reason, request ID, when) in the same transaction. Audit and fact tables can never be edited or deleted.
- **BR-61** Contractors see only their company's packages. Engineers act only on assigned packages. Out-of-scope resources return 404.
- **BR-62** Writes wait at most 5 s for the package lock, then return 503 BUSY_RETRY.
- **BR-63** The development clock override cannot be enabled in production.

---

## 22. Assumptions and deliberate deviations from the PDF

| # | PDF | RoadTrack | Why |
|---|---|---|---|
| C1 | Only the listed transitions are allowed | Adds `revoke` (→ REVOKED / PARTLY_APPROVED) | Required by Variant B. All other transitions match the PDF exactly. |
| C2 | Layer below must be *approved* | Must be *certified* (approved − at-risk) | Identical unless a revocation has happened (Variant B). The panel scenario is unaffected. |
| C3 | km done = approved length | Headline = certified km; approved and at-risk also shown | Variant B: "progress drops to match". Panel value 0.300 is unaffected. |
| C4 | Every upper-layer RFI is flagged | Live RFIs only; drafts shown in the impact preview | Drafts are re-checked at submit. Rejected and revoked RFIs carry no work. |
| C5 | Strip view has 4 statuses | Adds AT_RISK and REVOKED | Makes Variant B visible |
| C6 | "The rejected part becomes a new revision" | A middle approval yields two revisions | Two disjoint pieces cannot be one RFI |
| C7 | "Open" RFIs may not overlap | Open = Submitted, Scheduled, Inspected | A draft has not been raised yet |
| C8 | Packages are 20 km | Enforced 0–20000 | As specified |
| C9 | Next layer "hasn't started" | Rejected RFIs do not count as started | Agreed definition (BR-41) |
| C10 | No test clock mentioned | Development-only clock offset | Lets the 30-day and 48-hour rules be demonstrated; impossible in production |

| C11 | "Schedules the inspection, inspects" | The scheduled time is recorded, not enforced: an inspection may be recorded before it | Engineers inspect early when the site is ready; the timeline shows both times (DEC-40) |

Other assumptions: any assigned engineer may act on an RFI; layer order is global and frozen once RFIs exist; times are stored in UTC and shown in IST; photos and attachments are out of scope for v1; the stretch goals "weekly PDF" and "strip PNG export" are not built (km done as of any past date is).

---

## 23. Technical validation record

Before implementation, the database design was validated against a real **PostgreSQL 17.12** instance with **Prisma 7.10.1** and **pg 8.23.1** on Node 22:
- 32 of 32 database behaviour checks passed: lock assertion, lock timeout, exclusion constraints, multirange backstops, re-approval, immutability, union semantics, concurrent submissions.
- 5 of 5 Prisma Client checks passed.
- Prisma reported zero drift between schema and migrations.
- Migrations built the database from scratch twice; re-running them was a no-op.

Findings that shaped the design:
1. Advisory-lock calls must use `$executeRaw` (PostgreSQL `void` is unsupported by the adapter through `$queryRaw`).
2. Stored generated columns are NULL inside BEFORE triggers, so triggers compute ranges from `start_m` / `end_m`.
3. Prisma's datasource `extensions` setting is a preview feature, so `btree_gist` is declared in SQL only.
4. Foreign keys must declare `onUpdate: NoAction` to avoid drift.
5. The JS client generator (`prisma-client-js`) is required for a JavaScript codebase.

---

## 24. Milestones

| M | Scope | Exit criteria | Status |
|---|---|---|---|
| M0 | Monorepo, tooling, API/web skeletons, Docker Compose, CI, this document | CI green; `docker compose up --build --wait` gives healthy db, api and web; `GET /api/v1/health` through nginx returns `{status:"ok", db:"ok"}` | **done** (`b51cfd6`) |
| M1 | Pure domain: chainage, state machine, rule pipeline, partial split, cascade, progress, paint, invariants | unit + property tests green; ~100 % coverage of `domain/` | **done** (see below) |
| M2 | Prisma schema + SQL migrations, transaction helpers, error mapper, `migrate` service, idempotent seed | database backstop suite green; drift check passes in CI | **done** (see below) |
| M3 | Auth, CSRF, origin checks, RBAC + scope, Zod, hardening | security suite green | **done** |
| M4 | Core RFI workflow API, revisions, audit | panel steps 1, 2 and 4 + concurrency tests | **done** (`cde2f07`) |
| M5 | Partial approval | panel step 3 (0.300 km) | **done** (`7ca1fe9`) |
| M6a | Revocation, cascade, rework drafts, impact preview | revocation and concurrency tests | **done** (`ddd3588`) |
| M6b | Flag resolution, as-of history | full Variant B walkthrough test | **done** (`6510853`) |
| M7 | Progress, strip, stuck, plans, planned vs actual, dev clock | API tests + stress run with invariants | **done** (`ce45aca`) |
| M8 | Frontend shell and RFI flows; admin setup of users, packages and layer order (API + screens, DEC-30) | full flow works in the browser | **done** (`308ff57`, `b5be331`) |
| M9 | Dashboard, strip view, charts, revocation UX, audit viewer | demo script runs in the UI | **done** (`77ff36f`, `85a7f5e`) |
| M10 | Demo data, real-browser and accessibility review, README, recording, slides, deployment plan | submission-ready | **done** (`b3dcd39`, `57d0c0b`, `ac84ef1` and the M10 docs commit) |
| Release | Landing page and sign-in redesign, hosted deployment, live review and recording, submission package | live | **done** (`581977e`, `b135ac6`, `3000dfd`, `e461190` and the submission docs commit) |

### M1 steps

| Step | Content | Commit |
|---|---|---|
| M1.1 | Chainage parsing and formatting | `b62c78d` |
| M1.2 | Interval maths + property tests | `78abcb0` |
| M1.3 | Domain enums and Zod schemas | `1381444` |
| M1.4 | Domain types, errors and layer ordering | `9b93395` |
| M1.5 | RFI state machine with role and scope guards | `73d3d13` |
| M1.6 | Certified coverage and progress | `f104f8a` |
| M1.7 | Rule pipeline (layer, overlap) + own-layer risk rule | `0b6969a`, `1493a30` |
| M1.8 | Revision numbering and partial-approval split | `3b9cdf4` |
| M1.9 | Revocation cascade, flag guards and invariants | `fa3a2e0` |
| M1.10 | Strip-view painting | `0c98c33` |
| M1.11 | Domain coverage gate in CI | `b9ece28` |
| M1.12 | Documentation and decision record | this document's update |

### M3 steps

| Step | Content | Commit |
|---|---|---|
| M3 | Session authentication (JWT cookie, per-request user check, logout), CSRF and origin protection, JSON-only writes, rate-limited login, role and scope guards, the status table (DEC-15), scoped package reads, the web API client, the security test suite, the Compose sign-in smoke test, requirements traceability | the M3 commits |

### M2 steps

| Step | Content | Commit |
|---|---|---|
| M2.1 | Deterministic jsdom resolution, Node ≥ 22.13, main-only CI triggers | `72c10c6` |
| M2.2–M2.8 | Design decisions (DEC-07, DEC-11, DEC-13, DEC-20–DEC-25); schema and migrations (DB1–DB19, grants); transaction helpers and error mapper; seed and `migrate` service; integration, concurrency and cross-check suites; CI drift, seed and Compose checks | the M2 database commit |

Open questions carried into later milestones are listed in [`DECISIONS.md`](DECISIONS.md#open-items-by-milestone).
