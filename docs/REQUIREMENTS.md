# RoadTrack: Requirements traceability

Every requirement of the brief, traced to design, code, tests and status.

- **Source.** *Full Stack Developer Case Study Assignment* (Rodic), Assignment 4, *RFI workflow with layer-wise progress monitoring*, **Variant B: Revoked approval**, plus the rules, submission list and evaluation criteria that apply to every assignment. The PDF is not stored in the repository.
- **Wording.** Requirements are quoted or closely paraphrased, and IDs are this document's own. The architecture lives in [`ARCHITECTURE.md`](ARCHITECTURE.md) (§ numbers below) and decisions in [`DECISIONS.md`](DECISIONS.md).

**Status values:**
- **Done:** implemented and tested; the milestone is named.
- **Partial:** part of it is done, and the table names what remains and where.
- **Planned (Mx):** designed and scheduled for milestone Mx.
- **Stretch:** an optional item from the brief.

*Last reviewed: M7 (2026-12-02).*

---

## 1. Rules that apply to every assignment

| ID | Requirement (brief) | Design | Implementation | Tests / evidence | Status |
|---|---|---|---|---|---|
| G1 | Any stack; **explain why you chose your stack** | §4 "Stack rationale" | React, Express, PostgreSQL, Prisma | README "Technology", §4 | Done (M0); the slides (M10) repeat it |
| G2 | **One-command start** (`docker compose up`) **with sample data loaded** | §19 | `docker-compose.yml` (db → migrate + seed → api → web), `src/db/seed.js` | CI Compose smoke test; `seed.test.js` (run twice) | Done (M2). The demo data grows with each milestone (RFIs, flags, plans in M4–M7) |
| G3 | **Automated tests for the tricky rules** | §17 | Vitest unit, property, PostgreSQL integration and concurrency suites | coverage gate; CI | Done so far (M1–M3); grows per milestone |
| G4 | **Write down assumptions** | §22, DECISIONS.md | – | – | Done; kept current |
| G5 | Any sample data | §19 | fictional seed data | `seed.test.js` | Done (M2) |

## 2. What to submit

| ID | Requirement | Status |
|---|---|---|
| S1 | Git repository with a **README covering how to run it, the architecture, the data model and the assumptions** | Partial: README covers running and architecture and links §5 (data model) and §22 (assumptions). The final README is part of M10 |
| S2 | **Screen recording, 3–5 minutes** (backup for the live demo) | Planned (M10) |
| S3 | **PPT of 10–12 slides** | Planned (M10) |
| S4 | Hosted link (welcome, not required) | Optional; decide in M10 |

## 3. What the panel looks for

| ID | Criterion | Where it is addressed |
|---|---|---|
| E1 | The hard requirement works | layer rule along the chainage (§9), partial approval (§8), progress only from approvals (§10), panel scenario (§3); end-to-end in M4–M5 |
| E2 | Data model and architecture | §4, §5 (DB1–DB19), §13 |
| E3 | Your variant | §11, §12 and section 5 below; API M6a/M6b, UI M9 |
| E4 | Tests and code quality | §17; coverage gate (DEC-08); database backstop and cross-check suites (M2); security suite (M3) |
| E5 | Security and robustness | §15 (M3), §13 locking, DB7/DB15, error handling (§16) |
| E6 | UX for real users | §18; M8–M9 |
| E7 | Communication and the live change | docs; slides and recording (M10); small, readable modules for live changes |

## 4. Assignment 4: functional requirements

### Users and flow

| ID | Requirement (brief) | Design | Implementation | Tests | Status |
|---|---|---|---|---|---|
| U1 | **Contractor** raises an RFI for a package, layer and chainage range (e.g. 12+000 to 12+500), **corrects rejected work and resubmits** | §7, §8 | domain: `stateMachine.js` (create, edit, submit, revise), `revisions.js`; database: `rfi`, DB3, DB11, DB16 | `stateMachine.test.js`, `revisions.test.js`, `constraints.rfi/revisions` | Partial: domain, database and API done (M4: create, edit, submit, revise); UI in M8 |
| U2 | **Engineer** schedules, inspects, then **approves, rejects or approves part** of the range | §7, §8 | `stateMachine.js`, `revisions.js` (partial split); database DB4, DB18 | as above, `constraints.approvals` | Done for the API (M4–M5: schedule, inspect, approve, reject, partial approval); UI M8 |
| U3 | **Project manager** loads the monthly plan and watches the dashboard | §10 "Planned vs actual" | tables `plan`, `plan_entry` (M2) | `constraints.reference` (plans) | Planned: API M7, UI M9 |
| U4 | **Admin** sets up **packages (each 20 km, 0+000 to 20+000), the layer order and users** | §5 (package bounds CHECK, layer freeze), §16 `/admin/*` | database ready (M2): bounds enforced, layer order frozen once RFIs exist; `runConfigCommand`; password hashing and 409 `CONFLICT` for duplicates (M3) | `constraints.reference`, `env`/auth tests | Partial: admin API done (M8, DEC-36: users, companies, projects, 20 km packages, engineer assignments, layer order frozen once RFIs exist; `admin/admin.test.js`); screens M8 |
| U5 | **Status flow** Draft → Submitted → Scheduled → Inspected → Approved / Rejected / Partly approved; a rejected RFI is resubmitted as **a revision of the same number** (`PKG-1/GSB/0042/R1`) | §7, §8 | `TRANSITIONS`, `formatRfiNumber`, `nextRevisionNumbers`; DB16, DB14 `rfi_number_key` | `stateMachine.test.js` (every status × action × role), `revisions.test.js`, `test/integration/rfi/*` | Done for the API (M4); UI M8 |

### Core requirements

| ID | Requirement (brief) | Design | Implementation | Tests | Status |
|---|---|---|---|---|---|
| R1 | **State machine on the server**: only the listed transitions, only by the right role; anything else returns **an error with the reason, whatever the UI sends** | §7, §15, §16 | `stateMachine.js` (role → scope → status); DB16 (database backstop); Zod `.strict()` inputs; error envelope; status table (DEC-15) | `stateMachine.test.js`; `constraints.rfi` (DB16); M3 security suite (role, scope, strict input) | Done for the API (M4): action endpoints refuse wrong role/status with the reason; partApprove M5, revoke M6a |
| R2a | **Layer rule along the chainage**: accepted only if the layer below is approved over the whole range | §9, BR-30 (certified, C2) | `rules/lowerLayerCertified.js`; DB19 (I-Foundation at commit) | `lowerLayerCertified.test.js`, `crosscheck.*`, `test/integration/rfi/*` | Done (API M4) |
| R2b | The error **names the missing stretches**, e.g. *"GSB not approved on 10+500 to 10+700"* | §9, DEC-04 | `lowerLayerCertified.js`, `formatStretches` | `lowerLayerCertified.test.js`, `pipeline.test.js` (panel text), `test/integration/rfi/*`, CI Compose smoke | Done (API M4) |
| R2c | **Two open or approved RFIs for the same layer may not overlap** | §9, BR-31, DB1/DB5/DB6 | `rules/noOverlapOnLayer.js`; exclusion `rfi_open_no_overlap`; triggers DB5, DB6 | `noOverlapOnLayer.test.js`, `constraints.rfi/approvals`, `concurrency.test.js`, `test/integration/rfi/*` | Done (API M4) |
| R3 | **Partial approval**: approve part, reject the rest; the system **splits** the RFI; **the rejected part becomes a new revision** for the contractor | §8, BR-22, BR-32, C6 | `validatePartialApproval`, `splitLeftovers`, `planRevisionChildren`; DB3, DB10, DB18 | `revisions.test.js` (prefix, suffix, middle), `constraints.revisions`, `rfi/partial-approval.test.js` | Done for the API (M5: `POST /rfis/:id/partial-approve`); UI M8 |
| R4a | **Progress from approvals**: km done per package and layer = total length of approved stretches, **counting overlaps once** | §10, BR-40, C3 | `coverage.js` (`kmDone`, union before measuring); SQL `rt_certified` | `coverage.test.js` (property tests), `crosscheck.*`, `rfi/partial-approval.test.js` | Partial: `GET /packages/:id/progress` done (M5, approved / at-risk / certified km per layer, as of any time); dashboard M9 |
| R4b | **Strip view**: chainage across, layers down, coloured by status (approved, under inspection, rejected, not started) | §10, BR-43, C5, DEC-09 | `paint.js` (`paintStrip`) | `paint.test.js`, `rfi/reports.test.js` | Partial: API done (M7: `GET /packages/:id/strip`, past dates from status history); SVG M9 |
| R4c | **Clicking a stretch lists its RFIs** | §10 | `GET /rfis?packageId&layerId&from&to` (overlap filter) | `rfi/reports.test.js`, `rfi/list-detail.test.js` | Partial: API done (M7); UI M9 |
| R5 | **Planned vs actual**: PM uploads a **monthly plan of km per layer**; dashboard shows **planned and actual cumulative km per layer over time** and **how many days each layer is behind** | §10, BR-42 | `plan`, `plan_entry` tables (one active plan, DB14) | `constraints.reference`, `planning.test.js`, `rfi/reports.test.js` | Partial: API done (M7: plan upload and versions, planned vs actual, days behind); charts M9 |
| R6a | **Stuck stretches**: layer approved **over 30 days ago** but the **next layer hasn't started** | §10, BR-41, C9, C10 (dev clock) | `domain/stuck.js`, `GET /packages/:id/stuck`, `/admin/clock` | `stuck.test.js`, `rfi/reports.test.js` | Partial: API done (M7); UI M9 |
| R6b | **RFIs waiting more than 48 hours for inspection** | §10, BR-41 | `waitingForInspection`, `GET /packages/:id/stuck` | `stuck.test.js`, `rfi/reports.test.js` | Partial: API done (M7); UI M9 |
| R7 | **Two engineers at once**: only one succeeds, **the other sees a clear message** | §13, BR-13, BR-62 | `runPackageCommand` (package advisory lock, 5 s timeout), optimistic `version` (DB16: +1 per update), `mapDbError` | `concurrency.test.js`, `transactions.test.js` | Done for the API (M4: one succeeds, the other gets 409 STALE_RFI "Already approved by … at … IST"); UI message M8 |
| R8a | **Audit trail**: every change records **who, what, old value, new value and when** | §14, BR-60 | `audit_log` (append-only, DB9, DB15), `writeAudit`; `rfi_status_history` (DB17); login and logout audited (M3) | `constraints.immutability`, `grants.test.js`, `transactions.test.js`, auth suite | Done for every M4 command (one audit row each, status history by trigger); later commands follow the same pattern |
| R8b | **Tests for the chainage logic (gaps, overlaps, partial approval) and the state machine** | §17 | `chainage.test.js`, `intervals*.test.js`, `revisions.test.js`, `stateMachine.test.js` | coverage gate 100/95 % | Done (M1) |

### Panel scenario (must pass live)

| ID | Step | Status |
|---|---|---|
| P1 | GSB approved on 10+000–10+500 and 10+700–11+000 | Done as sample data (seed, M2) |
| P2 | WMM RFI 10+000–11+000 **refused, naming 10+500 to 10+700** | Done: API integration test and CI Compose smoke (M4) |
| P3 | WMM 10+000–10+500, approve only 10+000–10+300 → **WMM km done = 0.3** | Done: API integration test via `/packages/:id/progress` (M5) |
| P4 | **Approve one RFI from two browsers at the same moment** | Done for the API (M4 concurrency test); browser behaviour M8 |

### Stretch goals (optional)

| ID | Stretch | Status |
|---|---|---|
| ST1 | **km done as on any past date** | API done (`?asOf=` on progress, strip, planned vs actual, stuck; M5–M7); date picker M9 |
| ST2 | Weekly progress **PDF** per package | Stretch: decide in M10 |
| ST3 | Export the strip view as **PNG** | Stretch: decide in M9/M10 |

## 5. Variant B: Revoked approval

> *"A lab test fails on an approved stretch, and the engineer revokes the approval. Every upper-layer RFI on that stretch is flagged 'at risk', and progress drops to match."*

| ID | Requirement | Design | Implementation | Tests | Status |
|---|---|---|---|---|---|
| VB1 | A **lab test fails on an approved stretch**: the revocation records the reason and the **lab test reference** | §11, BR-12, DB8, DEC-23 | `validateActionPayload('revoke')` (`range`, `reason`, `labTestRef`); `revocation.lab_test_ref` required for LAB_TEST | `stateMachine.test.js`, `constraints.revocations`, `rfi/revocation.test.js` | Done for the API (M6a); dialog M9 |
| VB2 | The **engineer revokes** the approval (role and scope; the approval stays on record; revocation is permanent) | §7 (revoke), §11, BR-51 | `TRANSITIONS.revoke` (engineer on the package); `revocationImpact`; append-only `revocation` (DB2, DB3, DB9) | `cascade.test.js`, `constraints.revocations/immutability`, `rfi/revocation.test.js` | Done for the API (M6a: `POST /rfis/:id/revoke`) |
| VB2b | Revoking **part** of an approval (any contiguous range), RFI → REVOKED or PARTLY_APPROVED; a **rework draft** for the revoked range | §11, BR-50, DEC-13 | `revocationImpact` (`rfiStatusAfter`, `rework`); DB12, DB18 | `cascade.test.js`, `constraints.revisions/approvals`, `rfi/revocation.test.js` | Done for the API (M6a) |
| VB3 | **Every upper-layer RFI on that stretch is flagged "at risk"** (every layer above; one flag per contiguous piece) | §11, BR-50, C4, DEC-11 | `revocationImpact.flagsToRaise`; `risk_flag` table, DB3 flag rules, DB14 pieces; DB19 refuses a missed flag | `cascade.test.js`, `cascade.walkthrough.test.js`, `constraints.flags`, `crosscheck.*`, `rfi/revocation.test.js` (§11 T5–T7 through the API) | Done for the API (M6a); UI M9 |
| VB3b | At-risk RFIs **cannot be approved, and nothing new can be submitted on flagged metres**, until resolved | BR-52, DEC-10 | `rules/notAtRisk.js` in submit, approve and partial-approve | `notAtRisk.test.js` | Partial: enforced by the M4 submit and approve endpoints; flags are raised from M6a |
| VB3c | Ending a flag: **CLEARED** (lower layer re-certified; note), **REVOKED** (cascades), **SUPERSEDED** (automatic) | §11, BR-53–BR-56, DEC-12, DEC-14 | `checkClearFlag`, `checkResolveByRevoke`, `flagRevocationRanges`, `supersededFlags`; write-once resolution (DB9) | `cascade.test.js`, walkthrough T7–T14, `constraints.flags/invariants` | Done for the API (M6b: `POST /risk-flags/:id/clear`, `POST /risk-flags/:id/revoke`, flag list); UI M9 |
| VB4 | **Progress drops to match**: certified km = approved − revoked − at-risk, as a **union, measured once**, on the revoked layer and every layer above | §10, §11, BR-40, C3 | `coverage.js` (`certified`, `progress`); `revocationImpact.kmImpactByLayer`; SQL `rt_certified` | `coverage.test.js`, walkthrough §11 table, `crosscheck.*` (SQL = domain), `rfi/revocation.test.js` (km per layer after each step) | Done for the API (progress endpoint reflects revocations, M5/M6a); dashboard M9 |
| VB5 | **Impact preview** before confirming: flagged RFIs, affected drafts, km impact | §11, `GET /rfis/:id/revocation-impact` | `revocationImpact` (same plan for preview and command) | `cascade.test.js`, `rfi/revocation.test.js` | Done for the API (M6a); UI M9 |
| VB6 | **History preserved**: progress reproducible as of any past date (before or after the revocation) | §12, BR-44, DEC-07 | as-of functions (domain and SQL); `rfi_status_history` | walkthrough §12 table, `crosscheck.walkthrough` (as-of), `rfi/variant-b-walkthrough.test.js` (§12 through the API), `rfi/reports.test.js` (past-date strip) | Partial: API done (M6b–M7: `?asOf=` on progress and strip); replay UI M9 |
| VB7 | Invariants always hold: no certified layer over an uncertified one (I-Stack); live work on uncertified ground is always flagged (I-Foundation) | §11 | `invariants.js`; DB19 at every commit | property simulation, `constraints.invariants`, `crosscheck.property` | Done (domain M1, database M2) |
| VB8 | **Demonstrable end to end**: revoke → flags → km drop → resolve → recovery, in the API and the UI | §11 worked cascade | revoke, flag clear and revoke endpoints, progress | `rfi/variant-b-walkthrough.test.js` (T1–T15 and §12 through the API) | Partial: API done (M6b); UI and demo script M9; recording M10 |

## 6. Milestone plan against the requirements

| Milestone | Delivers (IDs) |
|---|---|
| M0–M2 (done) | G2, G5, R8b; domain and database for U1, U2, U5, R1–R4, R7, R8a, VB1–VB7 |
| **M3 (current)** | authentication, CSRF, roles and scope (R1 "right role", E5); DEC-15 status table |
| M4 | RFI workflow API: create, edit, submit, schedule, inspect, approve, reject, revise; audit on every command; **P2, P4**; STALE_RFI message (R7) |
| M5 | partial approval API (R3), **P3** (0.300 km) |
| M6a | revocation API, cascade, rework drafts, impact preview (VB1–VB5); DEC-12 |
| M6b | flag clearing, revoke-resolution, superseding (VB3c); full Variant B walkthrough as an API test (VB8) |
| M7 | progress, strip (R4), click-to-list (R4c), plans and planned vs actual (R5), stuck stretches (R6), as-of (ST1, VB6), dev clock (C10) |
| M8 | frontend shell and RFI flows (U1, U2, U5 UI), clear concurrency message (R7, P4); **admin setup: users, packages, layer order (U4, DEC-30)** |
| M9 | dashboard, strip view, charts, revocation UX with impact preview (VB3, VB5, VB8 UI), audit viewer |
| M10 | hardening, final README (S1), recording (S2), slides (S3), stretch decisions (ST2, ST3) |
