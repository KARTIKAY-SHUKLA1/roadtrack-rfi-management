// Data shapes used by the pure domain functions (ARCHITECTURE §5, M1 blueprint §2).
//
// The project is plain JavaScript, so shapes are documented as JSDoc typedefs:
// editors show them on hover and autocomplete, without a TypeScript build.
// Field meanings mirror the database columns planned for M2, so database rows
// can be mapped onto these shapes directly.
//
// Conventions:
// - chainage values are integer metres; ranges are half-open [start, end)
//   and are created with makeRange from @roadtrack/shared;
// - timestamps are epoch milliseconds (numbers), never Date objects;
// - enum-valued fields use the values from @roadtrack/shared enums.

/**
 * @typedef {Readonly<{ start: number, end: number }>} Range
 * Half-open chainage range in metres, as returned by makeRange.
 */

/**
 * @typedef {Readonly<{
 *   id: number,
 *   code: string,
 *   startM: number,
 *   endM: number,
 *   contractorCompanyId: number,
 * }>} Package
 * One contract: a stretch from 0+000 to 20+000 given to one contractor company.
 */

/**
 * @typedef {Readonly<{ id: number, code: string, name?: string, sequence: number }>} Layer
 * A road layer. A lower sequence is built first (closer to the ground).
 * The order is configuration data and is always passed in, never hard-coded.
 */

/**
 * @typedef {Readonly<{
 *   id: string,
 *   role: string,
 *   companyId?: number,
 *   packageIds: ReadonlyArray<number>,
 * }>} Actor
 * The user performing an action: only what the state machine needs for
 * role and scope checks (no authentication data).
 */

/**
 * @typedef {Readonly<{
 *   id: string,
 *   packageId: number,
 *   layerId: number,
 *   serial: number,
 *   revision: number,
 *   parentId: string | null,
 *   rootId: string,
 *   origin: string,
 *   status: string,
 *   range: Range,
 *   companyId: number,
 *   version: number,
 * }>} Rfi
 * A Request for Inspection (one revision). In M1 it is only input data.
 */

/**
 * @typedef {Readonly<{
 *   id: string,
 *   rfiId: string,
 *   layerId: number,
 *   range: Range,
 *   approvedAt: number,
 * }>} ApprovalSegment
 * Append-only fact: this stretch of this layer was approved at approvedAt.
 */

/**
 * @typedef {Readonly<{
 *   id: string,
 *   segmentId: string,
 *   layerId: number,
 *   range: Range,
 *   revokedAt: number,
 * }>} Revocation
 * Append-only fact (Variant B): part of one approval segment was revoked.
 */

/**
 * @typedef {Readonly<{
 *   id: string,
 *   rfiId: string,
 *   revocationId: string,
 *   layerId: number,
 *   range: Range,
 *   raisedAt: number,
 *   resolvedAt?: number,
 *   resolution?: string,
 * }>} RiskFlag
 * Marks part of an upper-layer RFI as at risk after a revocation below it.
 */

/**
 * @typedef {Readonly<{ code: string, message: string, details?: unknown }>} Violation
 * A business-rule failure. Rules return violations (all of them, together)
 * instead of throwing, so the user sees every problem at once.
 */

export {};
