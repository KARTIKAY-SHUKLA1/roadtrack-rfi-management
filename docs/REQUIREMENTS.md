# RoadTrack: Requirements compliance matrix

Every requirement of the brief, with where it is implemented, the evidence, and its status.

- **Source.** *Full Stack Developer Case Study Assignment* (Rodic), Assignment 4, *RFI workflow with layer-wise progress monitoring*, **Variant B: Revoked approval**, plus the rules, submission list and evaluation criteria that apply to every assignment. The PDF was re-read for this review. It is not stored in the repository.
- **Wording.** Requirements are quoted or closely paraphrased; IDs are this document's own. § numbers refer to [`ARCHITECTURE.md`](ARCHITECTURE.md); DEC numbers to [`DECISIONS.md`](DECISIONS.md).
- **Paths.** Code paths are relative to `apps/api/src` (API), `apps/api/test` (API tests) or `apps/web/src` (web) unless stated.

**Status values:**
- **COMPLETE:** implemented, and the evidence named (an automated test, or the recorded real-browser run on the live deployment, 2026-12-03, in [`DEMO.md`](DEMO.md)) shows it working.
- **PARTIAL:** part is done; the gap is named.
- **MISSING:** required and not done.
- **NOT APPLICABLE:** does not apply to this assignment, or is optional and was deliberately not built.

*Last reviewed: final submission audit (2026-12-03), after deployment.*

**Result:**
- **Mandatory requirements:** all COMPLETE.
- **Stretch goals:** 1 of 3 built.
- **Hosted link:** live at https://roadtrack-rfi-management.vercel.app (Vercel + Render + Neon PostgreSQL 17).
- **Docker Compose:** verified by the CI smoke test, not locally (no Docker on the review machine).

---

## 1. Rules for every assignment

| ID | Requirement (brief) | Implementation | Evidence | Status |
|---|---|---|---|---|
| G1 | Any stack; **explain why you chose your stack** | React + Express + PostgreSQL 17 + Prisma | README "Technology and why", §4 "Stack rationale", slides | COMPLETE |
| G2 | **One-command start** (e.g. `docker compose up`) **with sample data loaded** | `docker-compose.yml`: db → migrate (migrations + seed) → api → web; `db/seed.js`, `db/seedData.js` (baseline + demo story, DEC-39) | CI job "Docker Compose smoke test" (clean volume, `up --wait`, health, seed present, migrate idempotent); `integration/db/seed.test.js` (12/12, run twice, identical); M10 fresh database: seed ×2, second run creates 0 rows | COMPLETE. Compose itself verified in CI; the M10 machine has no Docker |
| G3 | **Automated tests for the tricky rules** | Vitest unit, property (fast-check), PostgreSQL integration, concurrency, security, web suites | Final run: 2,991 tests pass (README "Test results"); domain coverage 100% statements, lines and functions, 99.65% branches | COMPLETE |
| G4 | **If something is unclear, write down your assumption** | §22 (C1–C11), DECISIONS DEC-01–DEC-41 | README "Assumptions and decisions" | COMPLETE |
| G5 | Any sample data | Fictional companies, users, two packages, panel baseline, Variant B story, plans | `seed.test.js`; screenshots in `docs/screenshots/` | COMPLETE |
| G6 | Assignment 1 only: APK / TestFlight | — | — | NOT APPLICABLE (Assignment 4) |

## 2. What to submit

| ID | Requirement | Implementation / location | Evidence | Status |
|---|---|---|---|---|
| S1 | Git repository with a **README covering how to run it, the architecture, the data model and your assumptions** | [`README.md`](../README.md): sections Getting started, Architecture, Data model, Assumptions and decisions, plus features, Variant B, API, security, testing with results, deployment, limitations, embedded screenshots | The README itself; all links are relative | COMPLETE |
| S2 | **Short screen recording, 3–5 minutes** (backup for the live demo) | [`DEMO.md`](DEMO.md) script; scripted recording `tools/demo/demo.mjs` | `RoadTrack-demo.webm`, 4 min 17 s, 1280×800, recorded on the live deployment on 2026-12-03 (landing page, panel scenario P1–P4, Variant B revocation, at-risk cascade, rework, risk resolution, reporting, audit); not committed (large binary), handed over with the submission and reproducible with one command | COMPLETE |
| S3 | **PPT of 10 to 12 slides** | [`RoadTrack-presentation.pptx`](RoadTrack-presentation.pptx), 12 slides (editable, screenshots of the live site) | The file | COMPLETE |
| S4 | Hosted link (welcome, not required) | **https://roadtrack-rfi-management.vercel.app**: Vercel (SPA, `/api` rewrite in [`vercel.json`](../vercel.json)), Render (API), Neon PostgreSQL 17 with the least-privilege `roadtrack_app` role; public landing page and demo accounts ([`DEPLOYMENT.md`](DEPLOYMENT.md)) | The full demo (P1–P4 and Variant B through resolution) passed in Chromium on the live site; all 7 accounts sign in; `__Host-` cookies Secure, HttpOnly, SameSite=Strict; a foreign `Origin` gets 403; review of 20 screens, 0 axe violations after the fix below | COMPLETE |

## 3. What the panel looks for

| ID | Criterion | Where it is addressed | Status |
|---|---|---|---|
| E1 | The hard requirement works | Layer rule along the chainage (R2), partial approval (R3), progress only from approvals (R4); panel scenario P1–P4 passes in the API suite and in a real browser | COMPLETE |
| E2 | Data model and architecture | §4, §5 (tables, DB1–DB19), §13; README | COMPLETE |
| E3 | Your variant | Section 5 below (VB1–VB8) | COMPLETE |
| E4 | Tests and code quality | §17; coverage gate (DEC-08); lint and format gates; CI | COMPLETE |
| E5 | Security and robustness | §15 (sessions, CSRF, origins, rate limits, scope), §13 locking, DB7/DB15, error envelope (§16), production configuration guard | COMPLETE |
| E6 | UX for real users | Role-specific screens, server messages shown verbatim, impact preview, tables beside every chart; real-browser review (M10, then again on the live site): 0 axe WCAG 2.1 AA violations on 20 screens, keyboard sign-in, no sideways scroll at 390 px; public landing page and one-click demo accounts (DEC-40, DEC-41) | COMPLETE |
| E7 | Communication and the live change | Docs, slides, demo script and recording; small modules (one rule per file in `domain/rules/`) for a live change | COMPLETE |

## 4. Assignment 4: functional requirements

### Users and flow

| ID | Requirement (brief) | Implementation | Evidence | Status |
|---|---|---|---|---|
| U1 | **Contractor** raises an RFI for a package, layer and chainage range (e.g. 12+000 to 12+500), **corrects rejected work and resubmits** | `rfi/service.js` (create, edit, submit, revise), `domain/stateMachine.js`, `domain/revisions.js`; web `features/rfis/RfiFormPage.jsx`, `ActionPanel.jsx` | `integration/rfi/*` (create, edit, submit, reject → revise → resubmit); web `rfis.test.jsx`; recorded run (raise, edit, submit) | COMPLETE |
| U2 | **Engineer** schedules, inspects, then **approves, rejects or approves part** of the range | `rfi/service.js`; web `ActionPanel.jsx` (schedule, record inspection, approve, approve part, reject) | `integration/rfi/*`, `rfi/partial-approval.test.js`; web tests; recorded run | COMPLETE |
| U3 | **Project manager** loads the monthly plan and watches the dashboard | `rfi/reports.js` (plans, planned vs actual); web `features/dashboard` (`PlanUploadPanel.jsx`, `DashboardPage.jsx`) | `integration/rfi/reports.test.js`; web `dashboard.test.jsx`; screenshot 02 | COMPLETE |
| U4 | **Admin** sets up **packages (each 20 km, 0+000 to 20+000), the layer order and users** | `admin/service.js`, `routes/admin.js`; package bounds CHECK; layer order frozen once RFIs exist (DB9); web `features/admin` | `integration/admin/admin.test.js`; `constraints.reference`; web `admin.test.jsx`; screenshot 08 | COMPLETE |
| U5 | **Status flow** Draft → Submitted → Scheduled → Inspected → Approved / Rejected / Partly approved; a rejected RFI is resubmitted as **a revision of the same number** (`PKG-1/GSB/0042/R1`) | `TRANSITIONS`, `formatRfiNumber`, `nextRevisionNumbers`; DB16, DB14 `rfi_number_key` | `stateMachine.test.js` (every status × action × role); `revisions.test.js`; `integration/rfi/*`; recorded run (`PKG-1/WMM/0001/R1`) | COMPLETE |

### Core requirements

| ID | Requirement (brief) | Implementation | Evidence | Status |
|---|---|---|---|---|
| R1 | **State machine on the server**: only the listed transitions, only by the right role; anything else returns **an error with the reason, whatever the UI sends** | `domain/stateMachine.js` (role → scope → status, DEC-31 check order); DB16 backstop; strict Zod bodies; error envelope | `stateMachine.test.js`; `integration/rfi/*` (wrong role 403, wrong status 409 with reason, unknown fields 400); `constraints.rfi` | COMPLETE |
| R2a | **Layer rule along the chainage**: accepted only if the layer below is approved over the whole range | `domain/rules/lowerLayerCertified.js`; DB19 at commit | `lowerLayerCertified.test.js`, `crosscheck.*`, `integration/rfi/*` | COMPLETE |
| R2b | The error **names the missing stretches**, e.g. *"GSB not approved on 10+500 to 10+700"* | `lowerLayerCertified.js`, `formatStretches` | `pipeline.test.js`, `integration/rfi/*`, CI Compose smoke; recorded run (exact text on screen) | COMPLETE |
| R2c | **Two open or approved RFIs for the same layer may not overlap** | `domain/rules/noOverlapOnLayer.js`; exclusion `rfi_open_no_overlap`; triggers DB5, DB6 | `noOverlapOnLayer.test.js`, `constraints.rfi/approvals`, `concurrency.test.js` | COMPLETE |
| R3 | **Partial approval**: approve part, reject the rest; the system **splits** the RFI; **the rejected part becomes a new revision** | `validatePartialApproval`, `splitLeftovers`, `planRevisionChildren`; `POST /rfis/:id/partial-approve`; web "Approve part" with preview | `revisions.test.js` (prefix, suffix, middle), `constraints.revisions`, `rfi/partial-approval.test.js`; recorded run (R1 for 10+300–10+500) | COMPLETE |
| R4a | **Progress from approvals**: km done per package and layer = total length of approved stretches, **counting overlaps once** | `domain/coverage.js` (union before measuring); SQL `rt_certified`; `GET /packages/:id/progress`; dashboard km cards | `coverage.test.js` (property tests), `crosscheck.*`; recorded run (0.3 km) | COMPLETE |
| R4b | **Strip view**: chainage across, layers down, coloured by status (approved, under inspection, rejected, not started) | `domain/paint.js`; `GET /packages/:id/strip`; web `features/strip` (SVG, keyboard-operable, table alternative) | `paint.test.js`, `rfi/reports.test.js`, web `strip.test.jsx`; screenshot 03 | COMPLETE (plus REVOKED and AT_RISK colours, C5) |
| R4c | **Clicking a stretch lists its RFIs** | `GET /rfis?packageId&layerId&from&to`; strip side panel | `rfi/reports.test.js`, web `strip.test.jsx`; M10 browser review (clicked segment) | COMPLETE |
| R5 | **Planned vs actual**: PM uploads a **monthly plan of km per layer**; dashboard shows **planned and actual cumulative km per layer over time** and **how many days each layer is behind** | `domain/planning.js`, `rfi/reports.js`; `POST /packages/:id/plans`, `GET …/planned-vs-actual`; SVG charts with "days behind" badges and a table | `planning.test.js`, `rfi/reports.test.js`, web `dashboard.test.jsx`; screenshot 02 | COMPLETE |
| R6a | **Stuck stretches**: layer approved **over 30 days ago**, **next layer hasn't started** | `domain/stuck.js`, `GET /packages/:id/stuck`; dashboard "Bottlenecks" | `stuck.test.js`, `rfi/reports.test.js`; screenshot 02 (3 stuck stretches) | COMPLETE |
| R6b | **RFIs waiting more than 48 hours for inspection** | `waitingForInspection`, same endpoint; dashboard table | `stuck.test.js`, `rfi/reports.test.js`; screenshot 02 (BC waiting 565 h) | COMPLETE |
| R7 | **Two engineers at once**: only one succeeds, **the other sees a clear message** | `runPackageCommand` (package advisory lock), optimistic `version` → 409 `STALE_RFI` *"Already approved by ⟨name⟩ at ⟨time⟩"*; web shows it and reloads the RFI | `concurrency.test.js`, `transactions.test.js`, `integration/rfi/*`; web test; **recorded run: two real browsers, one approved, the other "Someone else acted on this RFI first. Already approved by Esha Engineer at 00:33:39 IST."** | COMPLETE |
| R8a | **Audit trail**: every change recorded with **who, what, old value, new value and when** | `audit_log` (append-only, DB9, DB15) written in every command's transaction; `rfi_status_history` (DB17); `GET /audit`; web audit page and RFI history | `constraints.immutability`, `grants.test.js`, `integration/admin/audit.test.js`, `integration/rfi/audit-history.test.js`; screenshot 07 | COMPLETE |
| R8b | **Tests for the chainage logic (gaps, overlaps, partial approval) and the state machine** | `chainage.test.js`, `intervals*.test.js`, `revisions.test.js`, `stateMachine.test.js` | Coverage gate (100% lines; 99.65% / 100% branches) | COMPLETE |

### Panel scenario (tested live)

| ID | Step | Evidence | Status |
|---|---|---|---|
| P1 | GSB approved on 10+000–10+500 and 10+700–11+000 | Seed baseline (`seed.test.js`) | COMPLETE |
| P2 | WMM 10+000–11+000 is **refused, naming 10+500 to 10+700** | API integration test; CI Compose smoke; recorded browser run | COMPLETE |
| P3 | WMM 10+000–10+500, approve only 10+000–10+300 → **WMM km done = 0.3** | API integration test (`/progress`); recorded browser run (dashboard card "0.3 km") | COMPLETE |
| P4 | **Approve one RFI from two browsers at the same moment** | Concurrency tests; web test; recorded run with two real browser contexts clicking together | COMPLETE |

### Stretch goals (optional)

| ID | Stretch | Evidence | Status |
|---|---|---|---|
| ST1 | **km done as on any past date** | `?asOf=` on progress, strip and reports; dashboard and strip date pickers; `variant-b-walkthrough.test.js` (§12 table); screenshot 03b | COMPLETE |
| ST2 | Weekly progress **PDF** per package | — | NOT APPLICABLE (optional; not built, DEC-40) |
| ST3 | Export the strip view as **PNG** | — | NOT APPLICABLE (optional; not built, DEC-40) |

## 5. Variant B: Revoked approval

> *"A lab test fails on an approved stretch, and the engineer revokes the approval. Every upper-layer RFI on that stretch is flagged 'at risk', and progress drops to match."*

| ID | Requirement | Implementation | Evidence | Status |
|---|---|---|---|---|
| VB1 | A **lab test fails on an approved stretch**: the revocation records the reason and the **lab test reference** | `validateActionPayload('revoke')` (`range`, `reason`, `labTestRef`); DB8 requires `lab_test_ref` for LAB_TEST | `stateMachine.test.js`, `constraints.revocations`, `rfi/revocation.test.js`; screenshot 05 | COMPLETE |
| VB2 | The **engineer revokes** the approval (role and scope; the approval stays on record; permanent) | `POST /rfis/:id/revoke`; append-only `revocation` (DB2, DB9) | `cascade.test.js`, `constraints.revocations/immutability`, `rfi/revocation.test.js`; recorded run | COMPLETE |
| VB2b | Revoking **part** of an approval; RFI → REVOKED or PARTLY_APPROVED; a **rework draft** for the revoked range | `revocationImpact` (`rfiStatusAfter`, `rework`); DB12, DB18 | `cascade.test.js`, `rfi/revocation.test.js`; recorded run (`PKG-2/SUBGRADE/0001/R1`) | COMPLETE |
| VB3 | **Every upper-layer RFI on that stretch is flagged "at risk"** (every layer above; one flag per contiguous piece) | `revocationImpact.flagsToRaise`; `risk_flag`; DB19 refuses a missed flag | `cascade.test.js`, `cascade.walkthrough.test.js`, `constraints.flags`, `crosscheck.*`, `rfi/revocation.test.js`; recorded run (4 flags: GSB, WMM, DBM, BC); screenshot 06 | COMPLETE (live RFIs; drafts listed in the preview, C4) |
| VB3b | At-risk RFIs **cannot be approved**, and **nothing new can be submitted on flagged metres**, until resolved | `rules/notAtRisk.js` in submit, approve and partial approve | `notAtRisk.test.js`; `rfi/rules.test.js` and `rfi/variant-b-walkthrough.test.js` (422 `AT_RISK` through the API) | COMPLETE |
| VB3c | Ending a flag: **CLEARED** (lower layer re-certified; note), **REVOKED** (cascades), **SUPERSEDED** (automatic) | `rfi/flags.js`, `checkClearFlag`, `checkResolveByRevoke`, `supersededFlags`; write-once resolution (DB9); web risk-flag actions | `cascade.test.js`, walkthrough T7–T14, `constraints.flags`, `rfi/variant-b-walkthrough.test.js` (clear, CLEAR_GUARD, revoke resolution); web `flags.test.jsx` | COMPLETE |
| VB4 | **Progress drops to match**: certified km = approved − revoked − at risk, as a **union measured once**, on the revoked layer and every layer above | `coverage.js` (`certified`); SQL `rt_certified`; dashboard "at risk" cards and banner | `coverage.test.js`, walkthrough km table, `crosscheck.*`, `rfi/revocation.test.js`; recorded run (GSB 0.8 → 0.6 km) | COMPLETE |
| VB5 | **Impact preview** before confirming: flagged RFIs, affected drafts, km impact | `GET /rfis/:id/revocation-impact` (the same plan as the command); web revoke dialog (confirm enabled only for the previewed range) | `cascade.test.js`, `rfi/revocation.test.js`, web tests; screenshot 05 | COMPLETE |
| VB6 | **History preserved**: progress reproducible as of any past date | As-of functions (domain and SQL); `rfi_status_history`; strip and dashboard date pickers | Walkthrough §12 table, `crosscheck.walkthrough`, `rfi/variant-b-walkthrough.test.js`, `rfi/reports.test.js`; screenshot 03b | COMPLETE |
| VB7 | Invariants always hold: no certified layer over an uncertified one (I-Stack); live work on uncertified ground always flagged (I-Foundation) | `domain/invariants.js`; DB19 at every commit | Property simulation, `constraints.invariants`, `crosscheck.property`; seed test (0 breaches) | COMPLETE |
| VB8 | **Demonstrable end to end**: revoke → flags → km drop → resolve → recovery, in the API and the UI | Endpoints above; web revoke dialog, risk flags, dashboard, strip | `rfi/variant-b-walkthrough.test.js` (T1–T15 and §12 over HTTP); recorded browser run (preview → revoke → flags → dashboard → history) | COMPLETE |

## 6. Gaps found and fixed in the M10 review

| Gap | Fix | Commit |
|---|---|---|
| A fresh stack had almost no data: an empty dashboard, no Variant B state, no stuck work (G2 "with sample data") | Demo story in the seed, on by default (DEC-39) | `b3dcd39` |
| Behind a hosted proxy chain the per-IP login limit would see the proxy, not the client | Configurable `TRUST_PROXY` | `57d0c0b` |
| Real-browser review: low colour contrast, colour-only inline links, sideways scroll at 390 px (E6) | Contrast, underline and layout fixes; 0 axe violations (DEC-40) | `ac84ef1` |
| README, architecture and requirements docs described M3-era status | Rewritten to match the implementation (S1) | M10 docs commit |
| Live review: the landing page's demo links had accessible names that did not contain their visible text (axe `label-content-name-mismatch`) | Names are now "Sign in as {name} ({role})" | `e461190` |
| Live recording: the strip's history replay failed for a moment before an approved RFI existed ("Approval segment … refers to an unknown RFI"; VB6) | Facts of RFIs that did not exist yet are left out; regression test | `0738f5c` |
