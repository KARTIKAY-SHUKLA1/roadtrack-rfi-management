# RoadTrack: Decision record

Decisions taken while implementing the architecture, and the questions still open. Each entry was checked against the code at commit `b9ece28` and against [`ARCHITECTURE.md`](ARCHITECTURE.md).

- The **business rules** (BR-xx) and **deliberate deviations from the brief** (C1–C10) agreed before implementation live in `ARCHITECTURE.md` §21–§22. They are not repeated here.
- An entry marked **implementation decision** was made during development where the specification is silent or ambiguous. It is not an assignment requirement and can be revisited.

**Status values:** DECIDED (agreed, not necessarily code yet) · IMPLEMENTED (in code and tested) · OPEN (needs a decision; milestone named) · SUPERSEDED (replaced by a later decision).

---

## Open items by milestone

| Milestone | Item |
|---|---|
| M2 | [DEC-11](#dec-11--db14-risk-flag-uniqueness-versus-multi-piece-flags) DB14 risk-flag key versus multi-piece flags |
| M2 (any time) | [DEC-16](#dec-16--leftover-ci-triggers) leftover `develop` / `feature/**` CI triggers |
| M2 (tooling) | [DEC-19](#dec-19--jsdom-pin-not-effective) jsdom pin not effective; [DEC-03](#dec-03--dependency-and-version-pins) `engines.node` should be ≥ 22.13 |
| M3 / M4 | [DEC-15](#dec-15--http-status-for-domain-codes) HTTP status for domain codes; names for 401 and 415 |
| M4 | [DEC-13](#dec-13--rework-range-semantics) whether a rework draft's range may be edited |
| M6a | [DEC-12](#dec-12--multi-piece-revoke-resolution) REVOKE resolution when the flagged approval has a hole |
| M2/M4 → M7/M9 | [DEC-07](#dec-07--strip-classification-timing-d6) RFI status history for past-date strips |
| any (confirmation) | [DEC-09](#dec-09--strip-priority-revoked-before-at_risk) REVOKED before AT_RISK, an implementation choice awaiting the owner's confirmation |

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
  - **jsdom 29.1.1 (intended):** jsdom 30+ requires Node ≥ 22.22.2, which the development machine (22.18) does not meet. **The pin is not effective; see [DEC-19](#dec-19--jsdom-pin-not-effective).**
  - **For M2 (validated, §23):** Prisma 7.10.1 (stable, not the 8.0 release candidate) with the `prisma-client-js` generator (JavaScript output).
- **Consequences.**
  - Upgrades are deliberate changes, verified by `npm run check` and CI.
  - **Known inconsistency (OPEN, trivial):** the root `package.json` declares `engines.node >= 22.12.0`, but jsdom 29.1.1 needs ≥ 22.13, so the effective minimum is **Node 22.13** (as the README states). Aligning the `engines` field is a one-line change for the next tooling commit. CI uses the latest 22.x via `.nvmrc`.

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
- **Consequences.** An accurate past-date strip replay needs RFI status history. The audit log (M2/M4) should record status transitions so M7/M9 can rebuild statuses as of T.
- **Milestone.** M1.10; resolution in M2/M4 (data) and M7/M9 (replay).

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
- **Decision — IMPLEMENTED (implementation decision).** Priority is `REVOKED > AT_RISK > APPROVED > UNDER_INSPECTION > REJECTED > NOT_STARTED` (`STRIP_PRIORITY`). REVOKED covers only metres that are **not approved again**: a re-approval shows APPROVED (BR-51).
- **Rationale.**
  - §10, BR-43 and the `STRIP_STATUS` enum all name REVOKED first.
  - A revocation is final, while a flag is provisional.
  - Showing "at risk" over revoked work would understate it.
  - Without the "not approved again" rule, REVOKED > APPROVED would hide every re-approval.
- **Consequences.** It is not an assignment requirement. Changing it means changing one constant and its tests. **Awaiting the owner's confirmation.**
- **Milestone.** M1.10.

## DEC-10 — Own-layer risk rule (`notAtRisk`)
- **Context.** §7 requires "no open risk flag on the range" for approve; BR-32 says no part of a partial approval may be at risk; BR-52 says flags block approval **and new submissions** on their metres. The first M1.7 commit (`0b6969a`) checked only the layer below.
- **Decision — IMPLEMENTED** (`1493a30`). `rules/notAtRisk.js` reports `AT_RISK` for every stretch of the range covered by an open flag of the RFI's own layer. It runs in all three rule sets (`submit`, `approve`, `partialApprove`), verified in `rules/index.js` and its tests.
- **Consequences.** A partial approval of only the clean part of a flagged RFI is allowed. A submission onto approved, flagged metres of the same layer gets both `AT_RISK` and `OVERLAP`, which are both true.
- **Milestone.** M1.7.

## DEC-11 — DB14: risk-flag uniqueness versus multi-piece flags
- **Context.** DB14 (§5) plans `UNIQUE (rfi_id, revocation_id)` on `risk_flag`, and a flag row has one `start_m`/`end_m`. But BR-50 requires each flag to cover **exactly** `X ∩ live range`. For an approved RFI whose effective approval already has a revoked hole inside X, that intersection is **two** disjoint pieces. The domain (`revocationImpact`) therefore returns one flag per piece. One flag spanning both pieces would also cover non-live metres, and because risk is computed per layer, it could wrongly mark another RFI's re-approved metres as at risk.
- **Status — OPEN (M2).** Options:
  1. Key `UNIQUE (rfi_id, revocation_id, start_m)`, one row per piece (smallest change; the domain already produces pieces).
  2. Keep one row per (RFI, revocation) with a multirange column (changes the domain shape and every flag consumer).
  3. Keep DB14 and refuse revocations that would need two pieces (removes a legitimate case).
- **Recommendation.** Option 1. Not decided; it must be settled when the M2 schema is written.
- **Milestone.** M2.

## DEC-12 — Multi-piece REVOKE resolution
- **Context.** Resolving a flag by REVOKE revokes `flag ∩ effective approval` (`flagRevocationRanges`). If the approval has a revoked hole inside the flag, that is two ranges, but a revocation covers one contiguous range. `revocationImpact` with `source: FLAG_RESOLUTION` resolves the source flag in the **first** revocation, which would leave the second piece's metres unprotected (an I-Foundation breach) if the caller stopped there.
- **Status — OPEN (M6a).** The service must either perform all pieces atomically (one transaction, the source flag resolved only once every piece is revoked) or safely refuse such a resolution. The M1 simulation skips this case deliberately.
- **Milestone.** M6a.

## DEC-13 — Rework range semantics
- **Context.** BR-22 says a REVOCATION_REWORK revision covers "exactly the revoked range". BR-22 also says a revision may shrink its parent's range, and BR-11 lets contractors edit an RFI's range while it is a DRAFT.
- **Implemented.**
  - `planRevisionChildren` creates the rework draft with **exactly** the revoked range.
  - The invariant `REWORK_WITHIN_REVOCATION` requires a rework revision to stay **within** its revocation's range, so it never escapes, while allowing a later shrink.
- **Status — OPEN (M4).** Whether the edit action may change a rework draft's range at all (strict "exactly", enforced at edit) or may only shrink it. Decide when the edit endpoint is built; tighten the invariant to equality if editing is forbidden.
- **Milestone.** M4.

## DEC-14 — Partly live flags stay open
- **Context.** §11 supersedes a flag when "the range is no longer live". A flag can become only partly live (part of its RFI's approval revoked).
- **Decision — IMPLEMENTED.** A flag is superseded only when **none** of its metres are live; a partly live flag stays open. Union semantics keep progress correct.
- **Consequences.** Rework approved inside such a flag's range is blocked by `notAtRisk` until an engineer clears the flag. The clear guard only requires the flag's live part to be certified, so this is safe, just one extra step.
- **Milestone.** M1.9.

## DEC-15 — HTTP status for domain codes
- **Context.** §16 doesn't place `INVALID_CHAINAGE`, `INVALID_RANGE`, `RANGE_OUTSIDE_PACKAGE`, `REASON_REQUIRED` or `LAB_REF_REQUIRED`, and doesn't name the codes for 401 and 415.
- **Status — OPEN (M3/M4).** Suggestion: 400 for malformed input (`INVALID_CHAINAGE`, `INVALID_RANGE`, `REASON_REQUIRED`, `LAB_REF_REQUIRED`), 422 for `RANGE_OUTSIDE_PACKAGE` (a business rule); 401 and 415 names added with authentication (M3).
- **Milestone.** M3/M4.

## DEC-16 — Leftover CI triggers
- **Context.** `.github/workflows/ci.yml` still triggers on pushes to `develop` and `feature/**` and on pull requests to `main`/`develop`, from the M0 branch model. The project now works on `main` only.
- **Status — OPEN (housekeeping).** The triggers are harmless, since only `main` exists. Narrowing them to `main` is a one-line CI change, best done with the next CI edit (e.g. M2's migration checks).
- **Milestone.** M2 or any CI change.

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
- **Status — OPEN (next tooling commit, before M8).** Make one jsdom version resolve for Vitest: pin `jsdom` at the root (or with npm `overrides`) to the intended version, then confirm with the same probe. Align `engines.node` (DEC-03) in the same commit.
- **Milestone.** Before M8 (frontend tests); can be done in M2.
