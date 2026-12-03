# RoadTrack: Decision record

Decisions taken while implementing the architecture, and the questions still open. DEC-01 to DEC-18 were checked against the code at commit `b9ece28`. The M2 entries (DEC-03, DEC-07, DEC-11, DEC-13, DEC-16 and DEC-19 updated; DEC-20 onward new) were checked against the M2 code. See also [`ARCHITECTURE.md`](ARCHITECTURE.md).

- The **business rules** (BR-xx) and **deliberate deviations from the brief** (C1–C10) agreed before implementation live in `ARCHITECTURE.md` §21–§22. They are not repeated here.
- An entry marked **implementation decision** was made during development where the specification is silent or ambiguous. It is not an assignment requirement and can be revisited.

**Status values:** DECIDED (agreed, not necessarily code yet) · IMPLEMENTED (in code and tested) · OPEN (needs a decision; milestone named) · SUPERSEDED (replaced by a later decision).

---

## Open items by milestone

| Milestone | Item |
|---|---|
| M7 / M9 | [DEC-07](#dec-07--strip-classification-timing-d6) use the M2 status history to replay past-date strips |

---

## DEC-01 — Pure domain first (M1 scope)
- **Context.** The M1 brief asked for a domain foundation including database and API work, while the approved architecture defines M1 as pure domain and M2 as the schema.
- **Decision — IMPLEMENTED.** M1 is pure domain logic only: no Prisma, repositories, routes or migrations. It includes the decision functions for partial approval and Variant B (blueprint D1, D1b). The architecture's worked examples are reproduced as domain tests (D7).
- **Rationale.** The hardest logic (interval maths, layer rules, the cascade) is proven first, cheaply, with property tests. M2's SQL backstops can then be tested against this reference implementation.
- **Consequences.** The database rules DB1–DB15 are designed but not built; the panel scenario is end-to-end only from M4/M5.
- **Milestone.** M1.

## DEC-02 — Interval maths lives in `packages/shared`
- **Context.** The architecture listed chainage, schemas and enums for `shared`, without saying where interval maths goes.
- **Decision — IMPLEMENTED** (blueprint D2). `intervals.js` is in `shared`. Business rules (state machine, rules, coverage, cascade, painting) stay in the API domain, because the server is the authority.
- **Rationale.** The UI needs the same maths for range pickers and previews (M8/M9); one implementation cannot drift.
- **Consequences.** `shared` is marked `sideEffects: false`, so the web bundle only includes what it uses.
- **Milestone.** M1.2.

## DEC-03 — Dependency and version pins
- **Decision — IMPLEMENTED** (blueprint D3 and later checks). All versions are exact.
  - **Test dependencies:** `fast-check` 4.11.0 and `@vitest/coverage-v8` 5.1.2 (matching Vitest 5.1.2) in `shared` and `api`; `zod` 4.6.7 in `shared`.
  - **ESLint 9.39.5, not 10:** `eslint-plugin-react` 7.37.5 does not support ESLint 10.
  - **jsdom 29.1.1:** jsdom 30+ requires Node ≥ 22.22.2, which the development machine (22.18) does not meet. The pin is effective since M2.1 ([DEC-19](#dec-19--jsdom-pin-not-effective)).
  - **M2:** Prisma 7.10.1 (`prisma`, `@prisma/client`, `@prisma/adapter-pg`; stable, not the 8.0 release candidate) with the `prisma-client-js` generator (JavaScript output); `bcryptjs` 3.0.3 (pure JavaScript, no native build in Alpine images) for the seed's password hashes, reused by M3.
- **Consequences.**
  - Upgrades are deliberate changes, verified by `npm run check` and CI.
  - `engines.node` is `>=22.13.0` (jsdom 29.1.1's floor; Prisma 7.10.1 needs ≥ 22.12), consistent with the README. `.nvmrc` stays at major `22`, so CI uses the latest 22.x. Resolved in M2.1 (`72c10c6`).

## DEC-04 — Layer-rule message format
- **Decision — IMPLEMENTED** (blueprint D4).
  - Missing stretches: *"GSB not approved on 10+500 to 10+700, 11+200 to 11+300"*.
  - Approved-but-flagged stretches: *"GSB approval at risk on 10+100 to 10+300"*.
  - When both occur, the two sentences are joined by ". ".
  - Code `LAYER_NOT_CERTIFIED`, with `details: { layer, layerId, missing, atRisk }`.
- **Rationale.** It keeps the panel's exact refusal text and gives clients structured stretches.
- **Milestone.** M1.7.

## DEC-05 — Chainage input format
- **Context.** The brief writes chainage as `km+mmm` (e.g. `12+300`) without a formal grammar. The original blueprint pattern `/^(\d{1,3})\+(\d{3})$/` allowed leading zeros.
- **Decision — IMPLEMENTED** (blueprint D5).
  - Pattern: `/^(0|[1-9]\d{0,2})\+(\d{3})$/` after trimming surrounding whitespace.
  - Kilometres: `0` or 1–3 digits with no leading zero. Metres: exactly three digits.
  - No signs, decimals, inner spaces, other separators or non-ASCII digits.
  - Values range from `0+000` to `999+999` (0–999 999 m).
  - Invalid input raises `ChainageError` (`INVALID_CHAINAGE`).
  - Package bounds (`0+000`–`20+000`, `PACKAGE_LENGTH_M`) are checked by `rangeInsidePackage`, not by the parser.
- **Rationale.** Every value has exactly one spelling, so values round-trip. Ambiguous input like `10+50` is refused instead of guessed.
- **Consequences.** UI forms must ask for `km+mmm` with three metre digits.
- **Milestone.** M1.1.

## DEC-06 — State-machine interface
- **Context.** §7 names guards informally ("`scheduled_for` set", "inspection notes", …), and `revoke` has two possible results.
- **Decision — IMPLEMENTED.**
  - **Payload fields** use the §5 column names in camelCase: `scheduledFor`, `inspectionNotes`, `reason`, `approvedRange`, `range`, `labTestRef`. Payloads are strict.
  - **`revoke` needs a range** (§7 guard, BR-50).
  - **Revoke outcome:** `assertTransition(rfi, action, actor, pkg, outcome?)` takes `{ fullyRevoked }` for revoke, computed by the cascade.
  - **Check order:** inputs → action → role → **scope → status**.
  - **Errors:** `FORBIDDEN_ROLE`, `FORBIDDEN_SCOPE`, `INVALID_TRANSITION` and `VALIDATION` (no new codes). A wrong reason alone gives `REASON_REQUIRED`, a wrong lab reference alone gives `LAB_REF_REQUIRED`.
- **Rationale.** Scope before status means outsiders learn nothing about an RFI (out of scope = 404, BR-61). Field names map directly onto columns.
- **Milestone.** M1.5.

## DEC-07 — Strip classification timing (D6)
- **Context.** Blueprint D6 deferred classifying RFIs into strip colours to M7, because colours such as UNDER_INSPECTION and REJECTED depend on RFI statuses.
- **Decision — IMPLEMENTED in M1.10, superseding D6 at the owner's request.** `paintStrip` classifies every colour from the facts and the RFI statuses supplied by the caller.
- **Limitation — OPEN.** REVOKED, AT_RISK and APPROVED come from timestamped facts and are exact for any past date. UNDER_INSPECTION and REJECTED use the current statuses supplied, because the domain has no status history.
- **Consequences.** An accurate past-date strip replay needs RFI status history.
- **Resolution of the data side — IMPLEMENTED (M2).** A dedicated append-only table `rfi_status_history` (`from_status`, `to_status`, `changed_at`, `changed_by`, `request_id`), rather than parsing the audit log:
  - It is written **by the database**: an AFTER trigger on every RFI insert and status change. No application path can change a status without leaving a row.
  - `changed_at` and `changed_by` come from the command context that `runPackageCommand` sets (`roadtrack.command_at`, `roadtrack.actor_id`), so the history uses the same clock as the facts, including the development clock. A status change without that context is refused (RT008), and so is a timestamp earlier than the RFI's previous row.
  - The table is append-only (UPDATE, DELETE and TRUNCATE refused), and the application role has INSERT and SELECT only.
  - Status at T = the `to_status` of the RFI's last history row with `changed_at ≤ T`. The mutable `rfi.status` column stays as the fast current value, never as history.
- **Still to do.** M7/M9 feed statuses as of T into `paintStrip` from this table.
- **Milestone.** M1.10; data in M2; replay in M7/M9.

## DEC-08 — Coverage gate: thresholds and scope
- **Decision — IMPLEMENTED** (blueprint D8, M1.11).
  - **Thresholds:** 100% statements, lines and functions; ≥ 95% branches.
  - **Scope:** all of `apps/api/src/domain/` and `packages/shared/src/`, no exclusions.
  - **Enforcement:** `npm run test:coverage` locally and in the CI quality job.
- **Measured at `b9ece28`.** API domain: 100 / 99.62 / 100 / 100 (statements / branches / functions / lines). Shared: 100% on all four.
- **Rationale.** The two uncovered API branches are unreachable defensive fallbacks (the "equal ids" case of two sort tie-breakers); the branch margin exists for exactly such code.
- **Consequences.**
  - Coverage must not depend on random property cases. Every function has a deterministic test, and coverage is identical between runs.
  - An unreachable merge step in `paint.js` was removed rather than excluded.
  - Thresholds are global, not per file; per-file thresholds are a one-line change if wanted.
- **Milestone.** M1.11.

## DEC-09 — Strip priority: REVOKED before AT_RISK
- **Context.** BR-43 gives "REVOKED/AT_RISK > APPROVED > UNDER_INSPECTION > REJECTED > NOT_STARTED", one tier for the first two without an order. They can apply to the same metre (a still-open flag over a revoked stretch, or a flagged rework under inspection).
- **Decision — DECIDED and IMPLEMENTED.** Priority is `REVOKED > AT_RISK > APPROVED > UNDER_INSPECTION > REJECTED > NOT_STARTED` (`STRIP_PRIORITY`). REVOKED covers only metres that are **not approved again**: a re-approval shows APPROVED (BR-51). Implemented in M1.10 as an implementation decision; **confirmed by the project owner on 2026-12-02** (option A of: A REVOKED first, B AT_RISK first, C a combined status).
- **Rationale.**
  - §10, BR-43 and the `STRIP_STATUS` enum all name REVOKED first.
  - A revocation is final, while a flag is provisional.
  - Showing "at risk" over revoked work would understate it.
  - Without the "not approved again" rule, REVOKED > APPROVED would hide every re-approval.
- **Consequences.** It is not an assignment requirement. It affects only the strip colours, never progress figures (computed from coverage) or the database (colours are derived, never stored). Changing it later means changing one constant and its tests.
- **Milestone.** M1.10; confirmed during M2.

## DEC-10 — Own-layer risk rule (`notAtRisk`)
- **Context.** §7 requires "no open risk flag on the range" for approve; BR-32 says no part of a partial approval may be at risk; BR-52 says flags block approval **and new submissions** on their metres. The first M1.7 commit (`0b6969a`) checked only the layer below.
- **Decision — IMPLEMENTED** (`1493a30`). `rules/notAtRisk.js` reports `AT_RISK` for every stretch of the range covered by an open flag of the RFI's own layer. It runs in all three rule sets (`submit`, `approve`, `partialApprove`), verified in `rules/index.js` and its tests.
- **Consequences.** A partial approval of only the clean part of a flagged RFI is allowed. A submission onto approved, flagged metres of the same layer gets both `AT_RISK` and `OVERLAP`, which are both true.
- **Milestone.** M1.7.

## DEC-11 — DB14: risk-flag uniqueness versus multi-piece flags
- **Context.** DB14 (§5) plans `UNIQUE (rfi_id, revocation_id)` on `risk_flag`, and a flag row has one `start_m`/`end_m`. But BR-50 requires each flag to cover **exactly** `X ∩ live range`. For an approved RFI whose effective approval already has a revoked hole inside X, that intersection is **two** disjoint pieces. The domain (`revocationImpact`) therefore returns one flag per piece. One flag spanning both pieces would also cover non-live metres, and because risk is computed per layer, it could wrongly mark another RFI's re-approved metres as at risk.
- **Options considered.**
  1. One row per piece, keyed on `start_m` as well (the domain already produces pieces).
  2. One row per (RFI, revocation) with a multirange column (changes the domain shape and every flag consumer).
  3. Keep the original key and refuse revocations that need two pieces (removes a legitimate case).
- **Decision — IMPLEMENTED (M2): option 1, in a stronger form.** One `risk_flag` row per contiguous piece. Instead of `UNIQUE (rfi_id, revocation_id, start_m)`, the database uses the exclusion constraint `risk_flag_pieces_disjoint`: `EXCLUDE USING gist (rfi_id WITH =, revocation_id WITH =, int4range(start_m, end_m, '[]') WITH &&)`.
  - Pieces of the same (RFI, revocation) may neither overlap nor touch: the inclusive `[]` range makes touching pieces conflict. Every stored piece is therefore a maximal contiguous piece, exactly what `revocationImpact` produces.
  - It implies the `start_m` key (two pieces with the same start overlap), so a separate unique index would be redundant.
  - Insert triggers also require each flag to lie inside its revocation's range and inside the flagged RFI's **live** range at that moment. A flag therefore never covers non-live metres (one broad flag over a hole is refused), and only live RFIs on a layer above the revoked one can be flagged.
- **Rationale.** No change to the domain; legitimate two-piece cases are stored exactly; duplicates and over-broad flags are refused by the database.
- **Milestone.** M2.

## DEC-12 — Multi-piece REVOKE resolution
- **Context.** Resolving a flag by REVOKE revokes `flag ∩ effective approval` (`flagRevocationRanges`). If the approval has a revoked hole inside the flag, that is two ranges, but a revocation covers one contiguous range. `revocationImpact` with `source: FLAG_RESOLUTION` resolves the source flag in the **first** revocation, which would leave the second piece's metres unprotected (an I-Foundation breach) if the caller stopped there.
- **Decision — DECIDED and IMPLEMENTED (M6a): atomic.** `resolveFlagByRevoke` (apps/api/src/rfi/revocation.js) revokes **every** piece of `flag ∩ effective approval` in one transaction, all with the same `operation_id` and `source_flag_id`. Each piece is planned by `revocationImpact` on the state left by the previous piece, cascades upward and gets its own rework draft (DB12). The source flag stays open until the last piece, which resolves it REVOKED, so no metre is ever left unprotected. Refusing such resolutions was rejected: it would leave the engineer no way to end the flag. Proven by `rfi/revocation.test.js` ("DEC-12"). Its endpoint is `POST /risk-flags/:id/revoke` (M6b).
- **M2 backstop.** The commit-time I-Foundation check (DB19, [DEC-22](#dec-22--database-backstops-beyond-db1db15)) refuses a transaction that resolves the source flag while leaving the second piece unprotected, so the unsafe half-done case cannot be stored. `revocation.operation_id` groups the pieces revoked by one command.
- **Milestone.** M6a.

## DEC-13 — Rework range semantics
- **Context.** BR-22 says a REVOCATION_REWORK revision covers "exactly the revoked range". BR-22 also says a revision may shrink its parent's range, and BR-11 lets contractors edit an RFI's range while it is a DRAFT.
- **Implemented.**
  - `planRevisionChildren` creates the rework draft with **exactly** the revoked range.
  - The invariant `REWORK_WITHIN_REVOCATION` requires a rework revision to stay **within** its revocation's range, so it never escapes, while allowing a later shrink.
- **Database (M2) — IMPLEMENTED.** The structural part is enforced by PostgreSQL:
  - a rework row must reference a revocation of its parent's approval segment, and its range must lie inside that revocation's range, both at insert and on any later range change;
  - a range can change only while the RFI is a DRAFT (DB9);
  - one rework per revocation (DB12);
  - siblings stay disjoint (DB10).
- **Application level.** That the initial rework equals the revoked range exactly is guaranteed by `planRevisionChildren` and the M6a revoke command, not by the database. The database permits a later shrink inside the revocation, consistent with BR-11 (DRAFT edits) and BR-22 (revisions may shrink).
- **Edit policy — DECIDED and IMPLEMENTED (M4).** A revision draft's range may be edited while it is a DRAFT, but only within the limits BR-22 sets for its origin. Each limit is checked by the edit command with a clear 400, and backed by the database:
  - every revision must stay inside its parent's range;
  - a partial-approval leftover must not cover the parent's approved part;
  - a rework draft must stay inside its revocation's range.
  So a rework can shrink (BR-11, BR-22 "may shrink") but never grow beyond what was revoked. The planner still creates it exactly equal to the revoked range.
- **Milestone.** M2 (database); M4 (edit policy).

## DEC-14 — Partly live flags stay open
- **Context.** §11 supersedes a flag when "the range is no longer live". A flag can become only partly live (part of its RFI's approval revoked).
- **Decision — IMPLEMENTED.** A flag is superseded only when **none** of its metres are live; a partly live flag stays open. Union semantics keep progress correct.
- **Consequences.** Rework approved inside such a flag's range is blocked by `notAtRisk` until an engineer clears the flag. The clear guard only requires the flag's live part to be certified, so this is safe, just one extra step.
- **Milestone.** M1.9.

## DEC-15 — HTTP status for domain codes
- **Context.** §16 doesn't place `INVALID_CHAINAGE`, `INVALID_RANGE`, `RANGE_OUTSIDE_PACKAGE`, `REASON_REQUIRED` or `LAB_REF_REQUIRED`, and doesn't name the codes for 401 and 415.
- **Decision — IMPLEMENTED (M3).** One table in the API, `apps/api/src/lib/httpStatus.js`, gives every code its status (domain errors carry none).
  - **Malformed input, 400:** `VALIDATION`, `INVALID_JSON`, `INVALID_CHAINAGE`, `INVALID_RANGE`, `REASON_REQUIRED`, `LAB_REF_REQUIRED`.
  - **Not signed in, 401:** `UNAUTHENTICATED` (no valid session) and `INVALID_CREDENTIALS` (failed login).
  - **Refused, 403:** `FORBIDDEN_ROLE`, `ORIGIN_NOT_ALLOWED`, `CSRF_TOKEN_INVALID`.
  - **Not found, 404:** `NOT_FOUND`, and `FORBIDDEN_SCOPE`. A domain `FORBIDDEN_SCOPE` is answered as a generic `NOT_FOUND`, because the domain message would reveal that the resource exists (BR-61).
  - **Other 4xx:** 413 `PAYLOAD_TOO_LARGE`; 415 `UNSUPPORTED_MEDIA_TYPE`; 429 `RATE_LIMITED` (with `Retry-After`).
  - **Conflicts, 409:** `INVALID_TRANSITION`, `STALE_RFI`, `OVERLAP`, `CONFLICT`.
  - **Business rules, 422:** `RANGE_OUTSIDE_PACKAGE`, `LAYER_NOT_CERTIFIED`, `AT_RISK`, `ALREADY_REVOKED`, `CLEAR_GUARD`.
  - **Server side:** 500 `INTERNAL` (also for any unknown code); 503 `BUSY_RETRY`.
  - **Unique violations.** Since M3 a database unique violation (23505) other than the ones mapped in M2 is 409 `CONFLICT`. For a known key (e-mail, codes, names) `details.field` names the field. This replaces the M2 interim 500, and its unit test was updated on purpose.
- **Milestone.** M3.

## DEC-16 — Leftover CI triggers
- **Context.** `.github/workflows/ci.yml` still triggers on pushes to `develop` and `feature/**` and on pull requests to `main`/`develop`, from the M0 branch model. The project now works on `main` only.
- **Decision — IMPLEMENTED (M2.1, `72c10c6`).** CI triggers on pushes and pull requests to `main` only. All jobs and protections are unchanged.
- **Milestone.** M2.1.

## DEC-17 — Revision numbering
- **Decision — IMPLEMENTED** (BR-20, §8).
  - Zero-based: the original is revision 0 and is written without a suffix (`PKG-1/GSB/0042`); later revisions are `/R1`, `/R2`, …
  - A new revision gets the highest revision **in the whole tree** + 1.
  - Several created at once (the two leftovers of a middle split) are numbered consecutively in chainage order.
  - The serial is padded to at least 4 digits and never truncated.
- **Milestone.** M1.8.

## DEC-18 — Input conventions for coverage, rules and the cascade
- **Decision — IMPLEMENTED.**
  - **One package per call:** facts carry no package id; the caller passes one package's facts (M2 queries per package).
  - **Fact lists are required:** `segments`, `revocations`, `flags` (and `rfis` where needed) must be passed explicitly, even as `[]`, because a forgotten `revocations` list would overstate progress.
  - **Malformed facts are refused with `VALIDATION`,** never guessed: unknown or cross-layer segment references, revocations outside their segment, duplicate ids, invalid timestamps, flags resolved before raised.
  - **Rule context:** a malformed context throws `VALIDATION` (programming error); a malformed requested range is reported as `INVALID_RANGE` (user error).
  - **Time:** epoch milliseconds; a fact at exactly T counts; a flag resolved exactly at T is closed (one shared `isOpenAt` rule).
- **Milestone.** M1.6–M1.9.

## DEC-19 — jsdom pin not effective
- **Context (found during the M1.12 audit).** `apps/web` pins `jsdom` 29.1.1 (DEC-03), but the lockfile also holds **jsdom 31.0.1 at the repository root**, left from the first M0 install and kept as Vitest's optional `jsdom` peer. Vitest is installed once at the root and loads `jsdom` from there.
- **Evidence.** A temporary probe test in `apps/web` (removed afterwards) reported `navigator.userAgent` = `… jsdom/31.0.1`. `npm ls jsdom` shows `@roadtrack/web → jsdom@29.1.1` and `@roadtrack/api → vitest@5.1.2 → jsdom@31.0.1`.
- **Impact.** The web tests pass, and CI (latest Node 22.x) meets jsdom 31's engine requirement. Locally on Node 22.18, jsdom 31 runs below its declared engine range, and the documented pin is not what actually runs.
- **Root cause (M2.1).** The root lockfile entry `node_modules/jsdom` 31.0.1 was marked `peer: true`: npm kept it as Vitest's optional `jsdom: '*'` peer. Worse, the tree was not reproducible:
  - On CI's newer Node 22, `npm ci` installed it and the web tests ran on jsdom 31.
  - On Node 22.18, `npm ci` skipped it (optional dependency, engine not met), and Vitest then failed with "Cannot find package 'jsdom'".
  - `npm ls` crashed on the tree.
- **Decision — IMPLEMENTED (M2.1, `72c10c6`).** The smallest fix, without overrides or a second pin:
  - The stale root entry is removed and the lockfile regenerated, so the web workspace's `jsdom` 29.1.1 is the single, hoisted copy.
  - Vitest's optional peer now dedupes to it (`npm ls jsdom` shows one version).
  - `engines.node` is raised to `>=22.13.0` (DEC-03).
- **Verification.** A clean `npm ci` reproduces the tree. A new test, `apps/web/src/test/environment.test.js`, asserts that the running jsdom (from its user agent) equals the exact version declared in `apps/web/package.json`. Against the old lockfile, that test failed in both machine configurations; against the new one it passes.
- **Follow-up fix (M2 verification).** Adding that second web test file exposed an intermittent failure. When both files run in the same Vitest worker, the side-effect import `@testing-library/jest-dom/vitest` is served from Node's module cache for the second file, so its `expect` lacks the matchers ("Invalid Chai property: toBeInTheDocument").
  - It reproduced 3/3 with `--no-file-parallelism`, and intermittently after a clean `npm ci`.
  - `apps/web/src/test/setup.js` now registers the matchers explicitly with `expect.extend(matchers)`, which runs for every file.
  - After the fix: 3/3 single-worker and 3/3 parallel runs pass.
- **Milestone.** M2.1.

## DEC-20 — `app_user` instead of `user`
- **Context.** §5 names the table `user`, a reserved word in PostgreSQL. Every hand-written trigger and query would have to quote it, and an unquoted `user` silently means `current_user`.
- **Decision — IMPLEMENTED (M2).** The table is `app_user`; the Prisma model is still `User`. Columns are as in §5.
- **Milestone.** M2.

## DEC-21 — `project` table
- **Context.** The M2 brief lists projects; §5 has no project table (the PDF speaks of "a road project" with several packages).
- **Decision — IMPLEMENTED (M2).** `project (id, code, name)`; every package belongs to one project. No business rule depends on it; it groups packages for dashboards and seed data.
- **Milestone.** M2.

## DEC-22 — Database backstops beyond DB1–DB15
- **Context.** The M2 brief requires that the database never accept a state the domain considers invalid. DB1–DB15 cover overlaps, containment, immutability and locks, but not the layer invariants, the state machine or the link between an RFI's status and its approval facts.
- **Decision — IMPLEMENTED (M2).** Four further rules, all in hand-written SQL:
  - **DB16 — status rules.** An RFI is inserted as DRAFT with version 0. Its status changes only along the §7 table. Every update increments `version` by exactly 1, so the optimistic `STALE_RFI` check can never be bypassed.
  - **DB17 — status history** ([DEC-07](#dec-07--strip-classification-timing-d6)).
  - **DB18 — status versus approval facts** (deferred to commit):
    - APPROVED means one segment equal to the RFI's range, with no revocations;
    - PARTLY_APPROVED means a partial segment, or a segment partly revoked, with something approved remaining;
    - REVOKED means nothing approved remains;
    - any other status means no segment.
  - **DB19 — package invariants** (deferred to commit). I-Foundation and I-Stack (§11) are evaluated by SQL multirange functions that mirror `coverage.js` (`rt_effective_approved`, `rt_open_risk`, `rt_certified`, `rt_live_range`, `rt_package_invariant_breaches`). A transaction leaving live work on uncertified, unflagged ground, or certified work above uncertified work, is rolled back (RT007).
- **Consequences.**
  - Within a command the write order is free: the cross-row checks run at COMMIT.
  - The database independently enforces the layer rule at submit and approve. The application still checks first, for the precise message (*"GSB not approved on 10+500 to 10+700"*).
  - Custom SQLSTATEs are catalogued in ARCHITECTURE §16.
- **Milestone.** M2.

## DEC-23 — Lab test reference is a text field
- **Context.** The M2 brief mentions "relevant lab-test references and other supporting records". §5 stores `revocation.lab_test_ref` as text; the brief and the architecture define no lab-test entity (results, files), and attachments are out of scope (§22).
- **Decision — IMPLEMENTED (M2).** No `lab_test` table. A LAB_TEST revocation requires a non-blank `lab_test_ref` (DB8); a FLAG_RESOLUTION revocation instead requires its source flag.
- **Milestone.** M2.

## DEC-24 — Partial unique keys as exclusion constraints
- **Context.** DB11, DB12 and the one-active-plan rule of DB14 are partial unique keys. Prisma 7 does not model partial indexes, so it reports them as drift.
- **Decision — IMPLEMENTED (M2).** They are written as `EXCLUDE USING btree (col WITH =) WHERE (…)`, which PostgreSQL enforces exactly like a partial unique index (SQLSTATE 23P01 instead of 23505). Prisma ignores exclusion constraints, so `npm run db:drift` reports no difference, and the error mapper translates the constraint names.
- **Milestone.** M2.

## DEC-25 — Integration test databases
- **Decision — IMPLEMENTED (M2).** `npm run test:integration` migrates a template database once per run with `prisma migrate deploy`, the same command used by Docker and CI. Each test file then works in its own clone (`CREATE DATABASE … TEMPLATE …`), dropped afterwards.
- **Rationale.** Layers are frozen once an RFI exists (DB9), so tests cannot share one database. Cloning is fast, and every run proves the migrations build a database from scratch.
- **Milestone.** M2.

## DEC-26 — CSRF token design
- **Context.** §15 asks for a "signed double-submit `X-CSRF-Token`" on every write, **including login**, but doesn't say how the SPA obtains the token or what it is signed with.
- **Decision — IMPLEMENTED (M3).**
  - **Format.** A token is `v1.<nonce>.<mac>` with `mac = HMAC-SHA256(csrfKey, nonce + "." + binding)`. The binding is the session's `jti` when signed in, or `anonymous` before login. `csrfKey` is derived from `JWT_SECRET` with a fixed label, so it is a different key from the one that signs sessions.
  - **Delivery.** The token is sent twice:
    - in an **HttpOnly** cookie (`__Host-rt_csrf` in production);
    - in the JSON body of `GET /auth/csrf`, and of login and logout, which rotate it.
    The SPA keeps the body copy **in memory** and echoes it in `X-CSRF-Token`.
  - **Acceptance.** A write is accepted only if header and cookie are identical **and** the MAC is valid for the current binding.
  - **Rotation.** Login issues a token bound to the new session and logout an anonymous one. A token from before login, or from another session, is refused.
- **Rationale.** Because the cookie is HttpOnly, no script can read the token from it. A cross-site page can't read the body copy (no CORS). It can't plant a valid token either:
  - SameSite=Strict and the `__Host-` prefix stop it setting or overwriting the cookie;
  - the binding stops reuse across sessions.
  The defence also doesn't depend on JavaScript being able to read cookies.
- **Milestone.** M3.

## DEC-27 — Cookies, origins and secret rules
- **Decision — IMPLEMENTED (M3).**
  - **Cookie names.** In production: `__Host-rt_session` and `__Host-rt_csrf`. Elsewhere: `rt_session` and `rt_csrf`. The `__Host-` prefix requires Secure, and local development runs on plain `http://localhost`.
  - **Cookie attributes.** Both cookies are HttpOnly, SameSite=Strict and Path=/, with Max-Age 8 h, and Secure in production.
  - **Allowed origins.** `ALLOWED_ORIGINS` is a comma-separated list of origins.
    - In development and test it defaults to `http://localhost:8080` (nginx) and `http://localhost:5173` (Vite).
    - In production it is required and every origin must be https.
    - A write whose Origin, or else Referer, is not listed, or which has neither, gets 403 `ORIGIN_NOT_ALLOWED`. An Origin of `null` is refused.
  - **JWT secret.** `JWT_SECRET` must be at least 32 bytes in every environment. In production the API refuses to start when it is:
    - the Compose default or the `.env.example` placeholder;
    - anything containing change-me, dev-only, example or placeholder;
    - a value with fewer than 12 distinct characters.
    Error messages never include the value.
- **Not yet applicable.** The development clock override (C10) is built in M7. It must be registered only when `NODE_ENV` is not production.
- **Milestone.** M3.

## DEC-28 — Session validation, logout and login hardening
- **Decision — IMPLEMENTED (M3).**
  - **Token check.** HS256 only, so `alg: none` and every other algorithm are refused. The claims must be exactly `sub, role, tv, jti, iat, exp`, and the lifetime at most 8 h.
  - **User check.** The user row is re-read on **every** request. A session ends when the user is inactive, missing, has a different role from the token, or a different `token_version`. An invalid session is treated as signed out; protected routes return 401 and clear the stale cookie.
  - **Logout.** Logout increments `token_version` (conditional on the version the session carried, so concurrent logouts increment once). This ends **all** of the user's sessions, as §15 specifies. It is audited as `auth.logout`. A successful login is audited as `auth.login`.
  - **Login.** It answers unknown e-mail, inactive account and wrong password with the same 401 `INVALID_CREDENTIALS`. It always runs one bcrypt comparison (against a dummy hash for unknown accounts), so neither the response nor its timing reveals which e-mails exist.
  - **Rate limiting.** In memory, failed attempts only, in a 15-minute window: 5 per e-mail and 20 per IP, then 429 `RATE_LIMITED` with `Retry-After`. A correct password is refused while blocked. In-memory state suits the single API instance; several instances would need a shared store.
- **Rationale.** Re-reading the user costs one indexed query per request. In exchange, deactivation, role changes and logout take effect immediately, not after up to 8 hours.
- **Known limitations (accepted).**
  - The limiter's memory is capped at 10,000 keys. Under an address-spraying attack the oldest keys are evicted, which can include a blocked one.
  - The client IP comes from `X-Forwarded-For` as trusted from loopback and private addresses (the nginx hop). A client on the same private network as the API could therefore vary its claimed IP; the per-e-mail limit still applies.
  - After a session is ended elsewhere, the SPA's session-bound CSRF token no longer matches. The client (`apiClient.js`) then fetches a fresh token and retries once.
- **Milestone.** M3.

## DEC-29 — Package visibility and read endpoints in M3
- **Context.** §15 says contractors see only their company's packages and engineers act only on assigned packages. It does not say what engineers may **see**.
- **Decision — IMPLEMENTED (M3).** Least privilege, in `domain/access.js` (`canViewPackage`):
  - contractors see their company's packages;
  - engineers see their assigned packages;
  - project managers and admins see all.
  The state machine now uses the same `isContractorOf` / `isAssignedTo` predicates, so viewing and acting share one rule. `GET /packages` and `GET /packages/:id` (read-only) are built in M3 to deliver "RBAC + scope" end to end. Out-of-scope and missing packages get the same 404.
- **Milestone.** M3.

## DEC-30 — Admin setup endpoints (users, packages, layer order)
- **Context.** §16 lists `/admin/users`, `/admin/packages` and `/admin/layers`, but no milestone in §24 owned them. Re-reading the brief during M3 showed this is a **requirement**, not an option: *"Admin: sets up packages (each 20 km, from 0+000 to 20+000), the layer order and users"* ([REQUIREMENTS.md](REQUIREMENTS.md), U4).
- **Decision — DECIDED (M3), to be implemented in M8.** The admin API and screens are built together in M8, next to the other frontend flows. M3 does not build them, because authentication does not depend on them. The groundwork is ready:
  - password hashing (`auth/passwords.js`);
  - 409 `CONFLICT` for duplicate e-mails and codes;
  - `requireRole`;
  - `runConfigCommand` for layer and package changes;
  - the database rules: package bounds fixed at 0–20000, and layer order frozen once any RFI exists.
  Until M8 the seed provides the users, packages and layers.
- **Milestone.** M8.

## DEC-31 — RFI command semantics (M4)
- **Decision — IMPLEMENTED (M4)**, in `apps/api/src/rfi/service.js`.
  - **Check order.**
    1. The RFI must exist and be visible to the actor (404).
    2. Role and scope (403 `FORBIDDEN_ROLE`).
    3. `expectedVersion` (409 `STALE_RFI`).
    4. Status (409 `INVALID_TRANSITION`).
    5. Action input (400).
    6. Business rules (409/422, with every violation in `details.violations`).
  - **Stale requests.** A request with an old version gets `STALE_RFI`, not `INVALID_TRANSITION`, even when the status has moved on. The message says who did what and when, from the RFI's latest audit row: *"Already approved by Eng. … at 14:02:11 IST"* (panel step 4).
  - **One transaction per command.** Each command runs in `runPackageCommand` and re-reads the package's facts under the lock. It writes the RFI (`version + 1`), its facts and one audit row. Status history comes from the database trigger.
  - **Serials.** `rfi_counter` allocates serials per (package, layer) under the package lock.
  - **Revise.** It creates one DRAFT revision with the parent's range and number `max in tree + 1`. A second revise of the same rejection is 409.
  - **Reject.** It supersedes the rejected RFI's open risk flags in the same transaction (BR-55). Otherwise a stale flag would later reduce certified progress on metres someone else gets approved.
  - **API input.** `scheduledFor` is an ISO 8601 date-time. Chainage is `km+mmm` text (`from`, `to`). Bodies are strict, so clients can never set status, version or actors.
  - **Seed.** The seed now drives its sample RFIs through this same service (§19).
- **Milestone.** M4.

## DEC-32 — Partial approval and the progress endpoint (M5)
- **Decision — IMPLEMENTED (M5).** Partial approval is `POST /rfis/:id/partial-approve` with `{ expectedVersion, from, to, reason }` (chainage text). It follows the DEC-31 check order. The approved part must be a proper sub-range (400 otherwise) and passes the `partialApprove` rule set (lower layer certified, not at risk).
  - **One transaction.** The RFI becomes PARTLY_APPROVED (its `decision_reason` is the reason), with one approval segment for exactly the approved part. One or two leftover DRAFT revisions are created in chainage order and numbered from the tree maximum. Flags of the RFI that covered only leftover metres are superseded (BR-55).
  - **Audit.** One `partApprove` row on the RFI, and one `create` row per leftover. The reason is "carried" in the leftover's audit row, not in its `decision_reason`, which belongs to a decision the leftover has not had yet.
  - **Progress brought forward from M7.** `GET /packages/:id/progress?asOf=` returns approved, at-risk and certified km per layer (km done = certified), from `coverage.js` in one snapshot read. It was needed to show panel step 3 (WMM km done = 0.300) end to end. M7 adds the strip view, plans and stuck stretches.
- **Milestone.** M5.

## DEC-33 — Revocation command and impact preview (M6a)
- **Decision — IMPLEMENTED (M6a)**, in `apps/api/src/rfi/revocation.js`.
  - **Revoke.** `POST /rfis/:id/revoke` with `{ expectedVersion, from, to, reason, labTestRef }`, by an engineer on the package, for an APPROVED or PARTLY_APPROVED RFI. It follows the DEC-31 check order. The plan's own refusals are 400 for a range outside the approval and 422 `ALREADY_REVOKED` naming the stretch.
  - **One transaction, in insert-rule order:**
    1. the revocation fact (`source` LAB_TEST, lab reference);
    2. the rework DRAFT for exactly X;
    3. one AT_RISK flag per contiguous piece on every live RFI of every layer above;
    4. resolutions (superseded own flags);
    5. the RFI's status (REVOKED, or PARTLY_APPROVED while approval remains, `version + 1`).
  - **Audit.** Rows go on the RFI (`revoke`, with the lab reference, operation id, rework and flag counts), the rework (`create`), every raised flag (`raise`) and every resolved flag.
  - **Preview.** `GET /rfis/:id/revocation-impact?from&to` runs the same `revocationImpact` plan in one snapshot read and writes nothing. It returns the resulting status, the rework number, the flags to raise (RFI numbers and stretches), affected drafts with the message their submission will get, and certified km before and after per layer. It is for engineers who could revoke.
  - **Progress.** Progress drops with no extra code: `/packages/:id/progress` derives it from the new facts.
  - **Query strings.** Chainage text in query strings must be URL-encoded (`+` is `%2B`).
- **Milestone.** M6a.

## DEC-34 — Ending risk flags: the recovery workflow (M6b)
- **Decision — IMPLEMENTED (M6b)**, in `apps/api/src/rfi/flags.js` and `routes/riskFlags.js`.
  - **Clear.** `POST /risk-flags/:id/clear { note }`, by an engineer assigned to the package.
    - It uses the domain guard `checkClearFlag` (BR-53): the **directly lower** layer must be certified over the flag's live part, and a note is required.
    - Refusals: 422 `CLEAR_GUARD` naming the stretches still not approved or still at risk, e.g. *"Cannot clear: WMM approval at risk on 10+300 to 10+400"*; 400 without a note; 409 if the flag already ended; 403 for another role; 404 out of scope.
    - The guard is checked before the note: a clear refused for both gets 422 and lists both problems.
    - Flags have no version. The package lock plus write-once resolution make a second clear a 409.
  - **Revoke.** `POST /risk-flags/:id/revoke { expectedVersion, reason }`, where `expectedVersion` is the flagged RFI's version. It runs `resolveFlagByRevoke` (DEC-12): every piece of the flagged approval under the flag is revoked atomically, cascading upward, and the flag ends REVOKED. Only approved RFIs can be revoked (409 otherwise, BR-54).
  - **Reading flags.** `GET /risk-flags?packageId&rfiId&open` and `GET /risk-flags/:id` are scoped like packages. Each flag carries its cause: the revocation's layer, range, reason, lab reference and time. The RFI detail now includes its flags (`flags`).
  - **No automatic clearing.** Re-approving a lower layer never clears upper flags (BR-56): an engineer clears them bottom-up.
- **Proof.** `rfi/variant-b-walkthrough.test.js` replays §11 T1–T14 through the API on PKG-2. The km figures match the documented table at every step. T15 approves the DBM rework and recovers the starting .500/.500/.400, and the §12 as-of table is reproduced.
- **Milestone.** M6b.

## DEC-35 — Reports and the development clock (M7)
- **Decision — IMPLEMENTED (M7).** Every report reads one package in one snapshot read and computes with the pure domain. Code: `apps/api/src/rfi/reports.js`, `domain/planning.js`, `domain/stuck.js`, `lib/devClock.js`, `routes/admin.js`.
  - **Strip view.** `GET /packages/:id/strip?asOf=` uses `paintStrip` (DEC-09 priority). RFI statuses come from `rfi_status_history` as of T, the last transition at or before T, so past-date strips are exact (DEC-07). Clicking a stretch is the existing `GET /rfis?packageId&layerId&from&to` overlap filter.
  - **Plans.** `POST /packages/:id/plans { entries: [{ layer, month: 'YYYY-MM', plannedKm }] }` is for the project manager. Values are monthly increments, stored in whole metres. A new version deactivates the previous one, which is kept; one active plan per package (DB14). `GET /packages/:id/plans` returns the active plan and every version.
  - **Planned vs actual.** `GET /packages/:id/planned-vs-actual?asOf=` gives, per layer and month:
    - planned km and cumulative planned km;
    - actual cumulative km, which is certified km as of the month end (or as of `asOf` in the current month);
    - planned to date, actual, and days behind.
    Months are calendar months in IST. The planned curve is linear within a month. Days behind is `now −` the moment the curve reached the actual km, and 0 when on or ahead of plan.
  - **Stuck stretches.** `GET /packages/:id/stuck?asOf=`:
    - (a) certified metres whose covering approval is over 30 days old and where no live next-layer RFI has started (drafts, rejected and revoked RFIs don't count; the top layer is excluded);
    - (b) SUBMITTED or SCHEDULED RFIs submitted more than 48 h ago.
  - **Development clock (C10).** `/admin/clock` is for admins (`GET`; `POST { now }` or `{ advanceHours }`).
    - It moves forward only (409 otherwise), because history must never go back. Each move is audited.
    - Commands and reports use it; sessions keep real time.
    - `server.js` creates it only outside production, and the route is mounted only when it exists (BR-63).
- **Milestone.** M7.

## DEC-36 — Admin setup API (M8)
- **Decision — IMPLEMENTED (M8)**, in `apps/api/src/admin/service.js` and `routes/admin.js`. It is for role ADMIN only. Every change runs in `runConfigCommand` (config lock exclusive, so it never interleaves with RFI commands) and is audited (`admin.*`).
- **Endpoints.**
  - **Users:** `GET/POST /admin/users` and `PATCH /admin/users/:id` (name, role, company, active, password).
  - **Companies:** `GET/POST /admin/companies`.
  - **Projects:** `GET/POST /admin/projects`.
  - **Packages:** `GET/POST /admin/packages`, always 0+000–20+000 (BR-02); `PUT /admin/packages/:id/engineers` replaces the assignments.
  - **Layers:** `GET/POST /admin/layers` (new layers go on top) and `PUT /admin/layers/order` (bottom to top, every layer once).
- **Guards** are checked before the database rules, with clear errors:
  - A contractor belongs to a contractor company, and a package goes to one (400).
  - Only engineers can be assigned. An assigned engineer keeps the ENGINEER role until unassigned (409).
  - An admin cannot deactivate or demote themself (409, no lock-out).
  - The layer order cannot change once any RFI exists (409; also database rule RT013).
  - A duplicate e-mail or code is 409 `CONFLICT` naming the field.
  - Passwords are at least 10 characters and bcrypt-hashed.
- **Sessions.** A role change, deactivation or password reset increments `token_version`, so the user's sessions end at once (DEC-28).
- **Development clock.** Its routes moved into this router and still exist only with a development clock (DEC-35).
- **Resolves.** DEC-30 (the API part; screens follow in M8).
- **Milestone.** M8.

## DEC-37 — Web application structure (M8)
- **Decision — IMPLEMENTED (M8)**, in `apps/web/src`.
  - **Libraries.** React 19 with react-router 7.18.6 (library mode) and TanStack Query 5.108.0. react-router 8 was not used: it requires Node ≥ 22.22, above the project's 22.13 floor (DEC-03).
  - **Structure.** By feature: `features/{auth,rfis,admin}`, shared `components/` and `lib/`. Admin pages load lazily.
- **Principles (ARCHITECTURE §18).**
  - The UI is a client of the rules. Action buttons come only from `allowedActions`, and server messages are shown word for word in `role="alert"`. The browser checks only chainage format and required fields.
  - **Stale versions:** a 409 `STALE_RFI` shows *"Someone else acted on this RFI first."* plus the server message, then reloads the RFI (panel step 4).
  - **Sessions:** any 401 returns to sign-in, then back to the requested page.
  - **Encoding:** query strings are always URL-encoded (`+` → `%2B`).
  - **Time:** times are shown in IST, and schedule times are sent with `+05:30`.
- **API additions for the UI.** `GET /layers` (the layer order, for any signed-in user). RFI summaries now carry `parentId`, so the revision tree can be shown.
- **Not yet verified.** M8 was verified with jsdom tests and API-level runs, not in a real browser. A visual and accessibility review in a browser is part of the final verification phase.
- **Milestone.** M8.

## DEC-38 — Audit viewer and the M9 screens
- **Decision — IMPLEMENTED (M9).**
  - **Audit API** (`apps/api/src/routes/audit.js`): `GET /audit?entityType&entityId&action&limit&before` is a read-only view of the append-only log. Each entry has the actor's name and role, old and new values, reason, request id and time. Entries come newest first, paged with `before`.
    - Admins and project managers browse everything.
    - Others see only the history of an RFI or risk flag they may see (404 otherwise).
    - There is no write route; the log stays INSERT/SELECT only for the app role (DB15).
  - **Web (M9),** with hand-written SVG and no chart library:
    - **Dashboard.** Certified km is the headline, with approved and at-risk km beside it. Planned-vs-actual charts carry days-behind badges. There are stuck-stretch and 48-hour-wait tables, an "as of" date picker that replays history (stretch goal ST1), and plan upload for the project manager.
    - **Strip view.** An accessible SVG: focusable segments, at-risk hatched so it never relies on colour alone, a legend in DEC-09 order, a table alternative, zoom and pan, and the as-of date and time picker. Clicking a stretch lists its RFIs.
    - **Revoke dialog.** It previews the impact (flags, affected drafts, km before and after) before confirmation is allowed.
    - **Risk flags.** A risk-flags page and actions (clear with note, revoke); CLEAR_GUARD is explained.
    - **Audit history.** On the RFI detail, and an `/audit` page for admins and project managers.
    - **Landing page.** Project managers and admins land on the dashboard.
  - **Action buttons on flags.** Flags have no `allowedActions`. The UI shows clear and revoke only to engineers assigned to the package, and revoke only for APPROVED or PARTLY_APPROVED RFIs. The server enforces both regardless.
- **Verification.** Checked with jsdom tests and against the real API in-process during M9; the real-browser visual and accessibility review followed in M10 ([DEC-40](#dec-40--final-verification-findings-m10)).
- **Milestone.** M9.

## DEC-39 — Demo data for the one-command start (M10)
- **Context.** The brief asks for a one-command start "with sample data loaded". The M2–M9 seed created only the panel baseline (four approved RFIs on PKG-1), so a fresh stack showed an empty dashboard, no Variant B state and no stuck work.
- **Decision — IMPLEMENTED (M10).** `seed({ demo: true })` adds a demo story **through the same services as the API**, with fixed, deterministic timestamps:
  - **PKG-2, Variant B on 5+000–6+000.**
    - Embankment, Subgrade, GSB and WMM are approved, DBM is approved on 5+000–5+800, and BC is submitted (waiting over 48 hours).
    - A failed GSB lab test then revokes 5+200–5+400. WMM, DBM and BC are flagged AT_RISK there, and a GSB rework draft exists.
    - Embankment 6+000–8+000, approved in October with nothing built on it, is a stuck stretch.
  - **PKG-1.** A monthly plan, plus an Embankment RFI on 12+000–12+500 waiting for inspection. The panel area (WMM and above on 10+000–11+000) is untouched, so panel steps 2–4 start clean.
  - **Monthly plans** for both packages (October 2026 to March 2027), uploaded by the project manager.
- **Defaults and idempotency.**
  - The CLI (and so Docker Compose) loads the demo unless `SEED_DEMO=false`. Tests call `seed()` without it, so their fixtures keep the plain baseline.
  - Re-running creates nothing. An RFI at or past its target status counts as done, revocations are matched by range, and plans are skipped once a package has one.
  - Proven by `db/seed.test.js`: runs twice with identical tables, and checks the Variant B state, the untouched panel area, and zero invariant breaches.
- **Milestone.** M10.

## DEC-40 — Final verification findings (M10)
- **Context.** DEC-38 left a real-browser and accessibility review for the final phase. M10 also prepared a hosted deployment plan.
- **Real-browser review — IMPLEMENTED.** Chromium (Playwright) ran an axe WCAG 2.1 AA scan of every screen and role, a keyboard-only sign-in, and a horizontal-overflow check at 390 px. Genuine findings, fixed in `ac84ef1`:
  - **Colour contrast.** White on `orange-500` badges, `slate-400` text and the faded version label fell below 4.5:1. They now use `orange-700`, `slate-500`/`slate-600` and full opacity.
  - **Links inside text** relied on colour alone. They are now underlined.
  - **Phone width.** The dashboard's bottleneck cards could not shrink below their tables (grid items need `grid-cols-1`), and screen-reader-only captions escaped the table scrollers. Scroll wrappers are now `relative`.
  - **Result.** 0 axe violations on all 19 captured screens, no horizontal scroll at 390 px, and keyboard-only sign-in works (skip link, visible focus). The *Sign in* button is skipped by Tab only while it is disabled (empty fields), which is intended.
  - **Expected console entry.** One 401 from `GET /auth/me` on the sign-in page: the session probe before anyone has signed in.
- **Proxy trust — IMPLEMENTED (`57d0c0b`).** `TRUST_PROXY` (Express `trust proxy` syntax or a hop count) replaces the fixed nginx setting, so the per-IP login limit sees the real client behind Vercel → Render. The default keeps the nginx hop.
- **Inspection timing — ASSUMPTION (C11).** The scheduled time is recorded and shown, not enforced: an engineer may record the inspection before the scheduled slot. The brief sets no rule, and blocking early inspections would only delay work.
- **Not built (stretch).** A weekly progress PDF and a strip PNG export. km done as of any past date is built (ST1).
- **Milestone.** M10.

## DEC-41 — Public landing page, demo accounts and the hosted deployment
- **Context.** The PDF welcomes a hosted link, and a reviewer opening it should understand the product and reach a working role in one click.
- **Landing page — IMPLEMENTED (`3000dfd`).** `/` is a public page: the problem, the six layers, the RFI state machine, the progress views, Variant B, the three working roles and a *Demo access* list. It renders at once, without waiting for `GET /auth/me`, so a sleeping free-tier API never blocks it, and it sends a signed-in user on to `/home`. The app's own home moved from `/` to `/home`; all other routes are unchanged.
- **Demo accounts — IMPLEMENTED.** The sign-in page lists the seeded accounts, and one click fills in the e-mail and password. The password shown depends on the host: `roadtrack-dev-only` on localhost and `RoadTrack-gx2ed6zy` on the live site. Both are public demo credentials for seeded, shared data, not secrets. The production password is the `SEED_USER_PASSWORD` used for the live seed.
- **Hosting — IMPLEMENTED (`581977e`, `b135ac6`).** Vercel serves the SPA and rewrites `/api/*` to Render, so the browser still sees one origin and the `__Host-` cookie, CSRF and origin checks are unchanged (no CORS). Rewrite caching is disabled for `/api`. Render runs the API with `TRUST_PROXY=2`. Neon PostgreSQL 17 uses the direct host, not the pooler, because each session sets `TimeZone=UTC` as a startup option. Migrations run once as the owner; the API and the seed connect as `roadtrack_app` (DB15 unchanged).
- **Live review — fixed (`e461190`).** axe on the live landing page found demo links whose accessible names did not contain their visible text. They are now named "Sign in as {name} ({role})".
- **History replay — fixed (`0738f5c`).** The recorded run on the live site showed that the strip's as-of replay failed for any moment before an approved RFI was created: RFIs were filtered to those existing at that moment, but their later approvals, revocations and flags were not. Those facts are now left out too (they all postdate the RFI); an integration test replays a moment before the first RFI.
- **Demo data.** Every visitor shares the live data. After a test or recording run it is reset to the seed (owner `prisma migrate reset`, then the seed as `roadtrack_app`; [DEPLOYMENT.md](DEPLOYMENT.md#notes)).
- **Milestone.** Release.
