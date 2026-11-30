# RoadTrack: Architecture

**RFI workflow with layer-wise progress monitoring.** Rodic Full Stack Case Study, Assignment 4, **Variant B (Revoked approval)**.

| | |
|---|---|
| Status | Approved blueprint v3.1 (2026-12-01) |
| Scope | Web application: React SPA + Express API + PostgreSQL |
| Source of truth for requirements | Rodic case-study PDF (not stored in this repository) |

This document records **what** the system does, **why** it is built this way, and the **rules** it enforces. Sections 21 (business rules) and 22 (assumptions) are the definitive lists.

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

| Requirement (PDF) | Where it is handled |
|---|---|
| Server-side state machine with role checks | §7, `domain/stateMachine` |
| Layer rule with the missing stretches named in the error | §9, `domain/rules` |
| No overlapping open or approved RFIs on a layer | §9, constraint DB1 + transactional check |
| Partial approval splits the RFI | §8 |
| Revisions `/R1`, `/R2`, … | §8 |
| Progress only from approvals, overlaps counted once | §10 |
| Strip view (chainage × layers, coloured, clickable) | §10 |
| Planned vs actual, days behind | §10 |
| Stuck stretches (30 days / 48 hours) | §10, BR-41 |
| Two engineers at once: exactly one succeeds | §13 |
| Audit trail (who, what, old, new, when) | §14 |
| Tests for chainage logic and state machine | §17 |
| **Variant B**: revoke, flag upper layers, drop progress | §11, §12 |
| One-command start with sample data | §19 |

**Panel acceptance scenario** (automated as an end-to-end API test):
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
         → domain (PURE functions: chainage · stateMachine · rules · partialSplit · cascade
                   · progress · paint · invariants)
         → repositories (Prisma 7.10.1, prisma-client-js + @prisma/adapter-pg)
                                             ▼
            PostgreSQL 17 (btree_gist · exclusion constraints · multirange triggers
                           · lock assertion · immutability triggers)
```

### Repository layout (npm workspaces)

```
apps/api         Express API, Prisma, domain logic
apps/web         React + Vite + Tailwind SPA
packages/shared  Shared by both: chainage parse/format, Zod schemas, enums, constants
docs/            This document
```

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

**Conventions:**
- Chainage is stored in **integer metres**. Ranges are **half-open** `[start, end)`.
- Timestamps are `timestamptz`, stored in UTC and displayed in IST.
- Reference data (company, package, layer) uses integer identity keys. Everything else uses UUIDs.
- All foreign keys are `ON DELETE RESTRICT ON UPDATE NO ACTION`. History can never be deleted by a cascade.

### Tables

| Table | Key columns | Notes |
|---|---|---|
| `company` | id, name, kind (CONTRACTOR / CLIENT) | |
| `user` | id, email, password_hash, name, role, company_id?, is_active, token_version, created_at | role ∈ CONTRACTOR, ENGINEER, PROJECT_MANAGER, ADMIN |
| `package` | id, code, name, start_m = 0, end_m = 20000, contractor_company_id | admin API enforces exactly 0–20000 |
| `package_engineer` | package_id, user_id | engineers allowed to act on a package |
| `layer` | id, code, name, sequence | global order; frozen once any RFI exists |
| `rfi_counter` | package_id, layer_id, next_serial | race-free serial allocation (`UPDATE … RETURNING`) |
| `rfi` | id, package_id, layer_id, serial, revision, parent_rfi_id, root_rfi_id, origin, origin_revocation_id, start_m, end_m, **chainage (generated int4range)**, status, description, created_by, submitted_at, scheduled_for, scheduled_by, inspected_at, inspected_by, inspection_notes, decided_at, decided_by, decision_reason, version, created_at, updated_at | number `PKG-1/GSB/0042/R1` is derived |
| `approval_segment` | id, rfi_id, package_id, layer_id, start_m, end_m, chainage, approved_by, approved_at | append-only fact |
| `revocation` | id, approval_segment_id, operation_id, package_id, layer_id, start_m, end_m, chainage, source (LAB_TEST / FLAG_RESOLUTION), source_flag_id?, reason, lab_test_ref?, revoked_by, revoked_at | append-only fact |
| `risk_flag` | id, rfi_id, revocation_id, package_id, layer_id, start_m, end_m, raised_at, resolved_at?, resolved_by?, resolution?, resolution_note?, resolution_revocation_id? | resolution columns are write-once |
| `plan` | id, package_id, version, uploaded_by, uploaded_at, is_active | one active plan per package |
| `plan_entry` | plan_id, layer_id, month, planned_m | monthly increments |
| `audit_log` | id, entity_type, entity_id, action, actor_id, actor_role, old_value (jsonb), new_value (jsonb), reason, request_id, created_at | append-only |

`rfi.origin` ∈ `NEW`, `REJECTION_REVISION`, `PARTIAL_LEFTOVER`, `REVOCATION_REWORK`.
`risk_flag.resolution` ∈ `CLEARED`, `REVOKED`, `SUPERSEDED`.

**Progress is never stored.** It is always derived from the fact tables (§10). The client's original problem was reports that never matched approvals. A stored progress figure can drift; a derived one cannot.

### Database-enforced rules

| ID | Mechanism | Rule |
|---|---|---|
| DB1 | `EXCLUDE USING gist (package_id =, layer_id =, chainage &&) WHERE status IN (SUBMITTED, SCHEDULED, INSPECTED)` | open RFIs on one layer never overlap |
| DB2 | `EXCLUDE USING gist (approval_segment_id =, chainage &&)` on `revocation` | no metre of an approval is revoked twice |
| DB3 | containment triggers | revocation ⊆ its segment; segment ⊆ its RFI; RFI ⊆ package; child revision ⊆ parent, and its root = the parent's root |
| DB4 | `UNIQUE (approval_segment.rfi_id)` | one approval decision per RFI |
| DB5 | multirange trigger on `approval_segment` insert | backstop: a new approval never overlaps effective approved coverage |
| DB6 | multirange trigger on `rfi` becoming SUBMITTED | backstop: an open RFI never overlaps effective approved coverage |
| DB7 | `rt_assert_package_lock()` trigger on rfi, approval_segment, revocation, risk_flag | writes are refused unless the transaction holds the package advisory lock |
| DB8 | CHECK constraints | `0 ≤ start < end`; resolution columns consistent; CLEARED requires a note; REVOKED requires `resolution_revocation_id`; LAB_TEST requires `lab_test_ref` |
| DB9 | immutability triggers | audit_log, approval_segment and revocation refuse UPDATE, DELETE and TRUNCATE; rfi and risk_flag refuse DELETE; flag resolution is write-once; RFI identity (package, layer, serial, revision, parent, root, origin, origin_revocation_id) never changes; RFI range is frozen after DRAFT |
| DB10 | `EXCLUDE USING gist (parent_rfi_id =, chainage &&) WHERE parent_rfi_id IS NOT NULL` | sibling revisions are always disjoint |
| DB11 | `UNIQUE (parent_rfi_id) WHERE origin = 'REJECTION_REVISION'` | one revision per rejection |
| DB12 | `UNIQUE (origin_revocation_id) WHERE origin = 'REVOCATION_REWORK'` | one rework draft per revocation |
| DB13 | CHECK constraints | `(parent_rfi_id IS NULL) = (origin = 'NEW')`; `(origin = 'REVOCATION_REWORK') = (origin_revocation_id IS NOT NULL)`; roots satisfy `root_rfi_id = id` |
| DB14 | `UNIQUE (package_id, layer_id, serial, revision)`, `UNIQUE (rfi_id, revocation_id)` on risk_flag, partial unique active plan | identity and uniqueness |
| DB15 | grants | the application role has only INSERT/SELECT on audit_log, approval_segment and revocation |

**Why some rules exist in both the application and the database:** the application check runs first and returns a precise message (*"GSB not approved on 10+500 to 10+700"*). The database check guarantees the invariant even if application code has a bug. Both are tested.

### Prisma representation
- `int4range` columns are declared as `Unsupported("int4range")? @default(dbgenerated())`. Exclusion constraints, triggers, functions and `btree_gist` live in hand-written SQL migrations. Prisma does not manage them and reports **zero drift** (verified).
- The `extensions = [...]` datasource property is still a preview feature in Prisma 7, so the extension is declared in SQL only.
- Every relation declares `onDelete: Restrict, onUpdate: NoAction` to match the SQL. Prisma's default `ON UPDATE CASCADE` would otherwise show as drift.
- The `prisma-client-js` generator is used because the newer `prisma-client` generator emits TypeScript only, and this project is JavaScript.

---

## 6. Chainage representation and interval algorithms

- `12+300` ↔ `12300`. Integers avoid floating-point drift.
- Half-open ranges: `[10000,10500)` and `[10500,10700)` **touch but do not overlap**. Length = `end − start`.
- Parse/format lives in `packages/shared`: `/^(\d{1,3})\+(\d{3})$/`.

Pure functions, each O(n log n):

| Function | Purpose |
|---|---|
| `normalize(list)` | sort and merge overlapping or touching intervals |
| `union(a, b)` | `normalize(a ∪ b)` |
| `subtract(a, b)` | gaps; produces the "missing stretches" error |
| `intersect(a, b)` | overlaps; drives the at-risk cascade |
| `totalLength(list)` | sum of the normalized set, so overlaps count once |
| `paint(intervalsByStatus, priority)` | sweep line for the strip view |

Layer rule: `missing = subtract([requested], certified(lowerLayer))`.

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

The table above is the single source of truth (`domain/stateMachine`):
- `assertTransition(rfi, action, user)` throws a typed error with the reason.
- `allowedActions(rfi, user)` is returned with every RFI, so the UI never decides rules.
- Illegal moves return **409 INVALID_TRANSITION**; the wrong role returns **403**.

Action endpoints (`POST /rfis/:id/approve`) are used instead of `PATCH {status}`. Each action has its own payload, role and guards, and a generic status patch invites the client to set any status it likes.

---

## 8. Revisions and partial approval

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

---

## 9. Layer and overlap rules

Validation is a **rule pipeline**: an ordered list of pure functions `(context) → violations[]`. All violations are returned together. Adding a rule, such as a curing time or a minimum length, means adding one function.

- **Layer rule:** the lower layer must be **certified** over the whole range. This is checked on submit **and again** on approve and partial approve, because the lower layer can be revoked in between. The bottom layer has no prerequisite.
- **Overlap rule:** on one layer, open RFIs may not overlap each other or the effective approved coverage. Drafts reserve nothing. Revoked metres become free for rework.

---

## 10. Progress, strip view, plan, stuck stretches

### Certified progress (no double subtraction)

For package P, layer L and time T:

```
Approved_L(T)  = normalize( ⋃ (segment − its revocations with revoked_at ≤ T) )   over segments with approved_at ≤ T
Risk_L(T)      = normalize( ⋃ flag ranges with raised_at ≤ T and (resolved_at is null or resolved_at > T) )
Certified_L(T) = Approved_L(T) − Risk_L(T)
kmDone_L(T)    = totalLength(Certified_L(T)) / 1000
```

Overlapping flags are combined as a **union before subtracting**, and length is measured **once at the end**. The formula `approved_km − Σ revoked_km − Σ flagged_km` is forbidden. With three flags `[10100,10300)`, `[10300,10400)` and `[10100,10300)`, the union is 300 m, not 500 m (verified with `range_agg` in PostgreSQL 17).

The dashboard shows **approved**, **at-risk** and **certified** km side by side. Certified is the headline figure.

### Strip view
- Server-computed coloured segments per layer, drawn as SVG.
- Priority: **REVOKED/AT_RISK > APPROVED > UNDER_INSPECTION > REJECTED > NOT_STARTED**.
- Clicking a stretch calls `GET /packages/:id/rfis?layer=&from=&to=`.
- A date picker replays history using the as-of functions.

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

### Revoking a range
Revoking range X (one contiguous range within the RFI's effective approved range, with a reason and lab reference) does all of the following in **one locked transaction**:

1. Inserts revocation facts linked to the **specific approval segment**. The approval is never edited or deleted.
2. Sets the RFI to REVOKED if nothing approved remains, otherwise to PARTLY_APPROVED.
3. Creates a rework DRAFT revision for X.
4. Flags every **live** RFI (Submitted, Scheduled, Inspected, Approved, Partly approved) on **every layer above**, with exactly `X ∩ live range`. For an approved RFI, the live range is its effective approved range.
5. Auto-supersedes flags whose range is no longer live.
6. Writes audit rows for everything.

Drafts get no flags, because they are re-checked at submit. They **are** listed in the impact preview `GET /rfis/:id/revocation-impact`, which returns `flaggedRfis`, `affectedDrafts` (with the reason their submission will be refused) and the km impact, before the engineer confirms.

### Ending a flag

| Resolution | How | Guard / effect |
|---|---|---|
| CLEARED | engineer, with a mandatory note | the **directly lower layer is certified over the entire affected range** (flag ∩ live range) |
| REVOKED | engineer; approved RFIs only | revokes the affected range, which cascades upward again |
| SUPERSEDED | automatic | the flagged RFI is rejected, the flagged part falls into a partial-approval leftover, or the range is no longer live |

- Flags on **open** RFIs cannot be resolved by REVOKE. They end through rejection, partial approval or eligible clearing.
- Re-approving a lower layer **never** clears upper flags automatically.
- Because `Certified_{L-1}` excludes layer L−1's own open flags, flags resolve **bottom-up** without any extra code.

### Revocation is permanent; re-approval is a new fact
A revoked stretch is approved again only through a new revision, a new inspection and a **new** approval segment. The original approval, its revocation and the new approval all remain. A revocation subtracts only from the segment it references, which is why the new approval counts in full.

### Invariants (property-tested)
- **I-Foundation:** for every live RFI X on layer L above the bottom, `liveRange(X) − Certified_{L−1} ⊆ openFlags(X)`.
- **I-Stack:** `Certified_L ⊆ Certified_{L−1}`. There is never certified WMM over uncertified GSB.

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

Every write to RFI or coverage data goes through **`runPackageCommand(packageId, actor, fn)`**:

```
BEGIN (READ COMMITTED)
  SET LOCAL lock_timeout = '5s'
  SELECT pg_advisory_xact_lock_shared(0, 0)     -- config lock (shared)
  SELECT pg_advisory_xact_lock(1, packageId)    -- package lock (exclusive)
  SELECT … FROM rfi WHERE id = $1 FOR UPDATE    -- re-read under lock; compare version
  domain checks → writes → audit → version + 1
COMMIT
```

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

---

## 14. Immutable audit history

- Audit rows are written by the application **inside the same transaction** as the change, through one helper. The application knows the actor, role, reason and request ID; a database trigger would see only rows.
- Immutability is enforced **by the database**: a trigger rejects UPDATE, DELETE and TRUNCATE, and the application role has INSERT/SELECT only.
- The domain facts (`approval_segment`, `revocation`, RFI revisions) are append-only too, so history is built into the data model, not only into the log.

---

## 15. Security

| Area | Decision |
|---|---|
| Passwords | bcrypt, cost 12; login rate-limited |
| Session | JWT HS256 (algorithm pinned), 8-hour expiry, claims `sub, role, tv, jti`; secret ≥ 32 bytes from the environment |
| Cookie | `__Host-rt_session` in production: HttpOnly, Secure, SameSite=Strict, Path=/ |
| Revocation of sessions | `token_version` is checked on every request; logout increments it, which ends **all** of that user's sessions |
| CSRF | (1) SameSite=Strict, (2) Origin/Referer allowlist on every write including login (if both are missing, the request is rejected), (3) signed double-submit `X-CSRF-Token`, (4) JSON-only writes |
| CORS | Not needed: the SPA and API are served from one origin. A split-origin setup is documented but not used. |
| Authorisation | Role from the state-machine table, plus resource scope: contractors see only their company's packages; engineers act only on assigned packages; out-of-scope resources return **404** |
| Input | Zod `.strict()` on body, query and params (no mass assignment: clients can never set `status`, `version` or `approved_by`) |
| Hardening | helmet (CSP, HSTS in production), JSON size limit, central error handler without stack traces, pino logs with request IDs |
| Production guard | The API refuses to start with `NODE_ENV=production` and a default or short `JWT_SECRET`. The dev clock override is never registered in production. |

---

## 16. API design (`/api/v1`)

```
POST /auth/login · POST /auth/logout · GET /auth/me
GET  /packages · GET /packages/:id
GET  /rfis?package&layer&status&from&to · GET /rfis/:id   (includes allowedActions, revisions, timeline)
POST /rfis · PATCH /rfis/:id (DRAFT only)
POST /rfis/:id/{submit|schedule|inspect|approve|reject|partial-approve|revise|revoke}
GET  /rfis/:id/revocation-impact
POST /risk-flags/:id/{clear|revoke}
GET  /packages/:id/{progress|strip|planned-vs-actual|stuck}?asOf=
POST /packages/:id/plans · GET /packages/:id/plans
GET  /audit?entityType&entityId
Admin: /admin/users · /admin/packages · /admin/layers · (dev only) /admin/clock
GET  /health
```

Every command body carries `expectedVersion`. Error format: `{ "error": { "code", "message", "details" } }`.

| Status | Codes |
|---|---|
| 400 | VALIDATION |
| 401 / 403 / 404 | not authenticated / wrong role / not found or out of scope |
| 409 | INVALID_TRANSITION, STALE_RFI, OVERLAP |
| 415 | non-JSON write |
| 422 | LAYER_NOT_CERTIFIED, AT_RISK, ALREADY_REVOKED, CLEAR_GUARD |
| 503 | BUSY_RETRY (lock timeout, SQLSTATE 55P03) |

Database errors reach the application as Prisma `P2039`, with the SQLSTATE at `e.meta.driverAdapterError.cause.originalCode`:
- `RT002`, `RT003` and `23P01` map to 409.
- `55P03` maps to 503.
- `RT001` and `RT01x` map to 500 and are logged, because they signal a programming error.

---

## 17. Testing strategy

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

---

## 18. Frontend architecture

- **Libraries:** React Router (role-guarded routes), TanStack Query (server state, invalidation, refetch on 409), React Hook Form + Zod from `shared`, Tailwind, Recharts, custom SVG strip view.
- **Folders:** `features/{auth,rfis,progress,plans,admin,audit}`, each with its own pages, components and API hooks.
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
  db       postgres:17-alpine · named volume · healthcheck (pg_isready)
  migrate  one-shot: prisma migrate deploy + idempotent seed        (added in M2)
  api      node:22-alpine · non-root · healthcheck GET /api/v1/health
  web      multi-stage Vite build → nginx:alpine · serves the SPA · proxies /api → api
```

- Single origin on `http://localhost:8080`.
- `docker/postgres/initdb` creates the least-privilege application role and the test database on first initialisation. Reset with `docker compose down -v`.
- Containers run with `TZ=UTC`, and IST is applied only for display.
- Compose provides **development-only** defaults so one command works. Production requires real secrets and fails fast without them.
- The seed (M2) writes through the same service layer as the API: it takes the package lock, writes audit rows and is idempotent.
- `.gitattributes` forces LF so shell scripts work in Linux containers from a Windows checkout.

---

## 20. Engineering workflow

The project uses a **main-only** workflow, suited to a single owner delivering in milestones.

- **Branch:** `main` is the primary development branch. Each meaningful, tested step is committed and pushed directly to `main`.
- **Feature branches:** short-lived and used only when genuinely needed, for example when a risky change should pass CI before it reaches `main`. Such a branch is merged back into `main` (fast-forward where possible) and then removed.
- **No history rewriting:** `main` is never force-pushed.
- **Before every commit:** the relevant checks run locally (lint, format check, unit tests, and build where the change affects it). A change is not described as tested unless its tests actually ran.
- **Before every push:** author **and** committer identity are verified to be the project owner. A repository-local `commit-msg` hook rejects AI co-author trailers. Commit messages carry no AI attribution.
- **Commits:** Conventional Commits, small and frequent, with tests in the same commit as the code they cover.
- **CI:** GitHub Actions on every push to `main` (and to any feature branch) runs lint, format check, unit tests, the web build, integration tests on PostgreSQL 17 and a Docker Compose smoke test. A milestone is complete only when CI is green on `main`.
- Never committed: `.env` files, secrets, the assignment PDF, build output.

*History:* M0 was developed on `feature/m0-foundation` under an earlier `main`/`develop`/pull-request model and then fast-forwarded into `main`. The workflow was simplified to the main-only model above after M0.

---

## 21. Business rules (definitive)

### Chainage
- **BR-01** Chainage is stored in integer metres and displayed as `km+mmm`. Ranges are half-open `[from, to)`; touching ranges do not overlap; minimum length is 1 m.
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
- **BR-43** Strip-view priority is REVOKED/AT_RISK > APPROVED > UNDER_INSPECTION > REJECTED > NOT_STARTED. Clicking a stretch lists the RFIs overlapping it.
- **BR-44** Any progress figure can be recomputed as of any past time from append-only facts.

### Variant B
- **BR-50** Revoking range X writes revocation facts, sets the RFI to REVOKED or PARTLY_APPROVED, creates a rework draft, and flags every **live** upper-layer RFI on every layer above with `X ∩ live range`. Drafts are not flagged but are listed in the impact preview.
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

Other assumptions: any assigned engineer may act on an RFI; layer order is global and frozen once RFIs exist; times are stored in UTC and shown in IST; photos and attachments are out of scope for v1.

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

| M | Scope | Exit criteria |
|---|---|---|
| M0 | Monorepo, tooling, API/web skeletons, Docker Compose, CI, this document | CI green; `docker compose up --build --wait` gives healthy db, api and web; `GET /api/v1/health` through nginx returns `{status:"ok", db:"ok"}` |
| M1 | Pure domain: chainage, state machine, rule pipeline, partial split, cascade, progress, paint, invariants | unit + property tests green; ~100 % coverage of `domain/` |
| M2 | Prisma schema + SQL migrations, transaction helpers, error mapper, `migrate` service, idempotent seed | database backstop suite green; drift check passes in CI |
| M3 | Auth, CSRF, origin checks, RBAC + scope, Zod, hardening | security suite green |
| M4 | Core RFI workflow API, revisions, audit | panel steps 1, 2 and 4 + concurrency tests |
| M5 | Partial approval | panel step 3 (0.300 km) |
| M6a | Revocation, cascade, rework drafts, impact preview | revocation and concurrency tests |
| M6b | Flag resolution, as-of history | full Variant B walkthrough test |
| M7 | Progress, strip, stuck, plans, planned vs actual, dev clock | API tests + stress run with invariants |
| M8 | Frontend shell and RFI flows | full flow works in the browser |
| M9 | Dashboard, strip view, charts, revocation UX, audit viewer | demo script runs in the UI |
| M10 | Hardening, README, recording, slides | submission-ready |
