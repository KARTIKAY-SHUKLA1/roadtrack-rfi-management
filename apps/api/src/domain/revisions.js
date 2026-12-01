// RFI revisions and partial-approval splitting (ARCHITECTURE §8, BR-20..22, BR-32).
//
// Numbering (BR-20, §8):
//   - every revision is its own RFI row; all rows of one tree share a serial;
//   - the original RFI is revision 0 and is written without a suffix:
//     PKG-1/GSB/0042, then PKG-1/GSB/0042/R1, /R2, ...;
//   - a new revision gets (highest revision in the whole tree) + 1, never
//     "parent + 1", so numbers stay unique when branches grow independently;
//   - when several revisions are created at once (the two leftovers of a
//     middle split) they get consecutive numbers in chainage order.
//
// Partial approval (BR-32) approves ONE contiguous PROPER sub-range: a
// prefix, a suffix or a middle part, never the whole range. The leftover
// pieces (one or two) each become a new DRAFT revision (BR-22).
//
// Not checked here: whether the actor may act and the RFI's status (state
// machine), whether the approved part is at risk or its lower layer is
// certified (rule pipeline), and "at most one revision per rejection"
// (needs existing children: database DB11 + service).

import {
  ERROR_CODES,
  RFI_ORIGIN,
  RFI_STATUS,
  contains,
  formatRange,
  isRange,
  makeRange,
  subtract,
} from '@roadtrack/shared';
import { DomainError } from './errors.js';

const isNonNegativeInt = (value) => Number.isSafeInteger(value) && value >= 0;
const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const isText = (value) => typeof value === 'string' && value.trim() !== '';

function invalid(message, details) {
  return new DomainError(ERROR_CODES.VALIDATION, message, details);
}

/**
 * The human-readable RFI number, e.g. "PKG-1/GSB/0042" (revision 0) or
 * "PKG-1/GSB/0042/R2". The serial is padded to at least four digits.
 * @param {{ packageCode: string, layerCode: string, serial: number, revision: number }} parts
 * @returns {string}
 */
export function formatRfiNumber({ packageCode, layerCode, serial, revision }) {
  if (!isText(packageCode)) throw invalid('packageCode must be non-empty text');
  if (!isText(layerCode)) throw invalid('layerCode must be non-empty text');
  if (!isPositiveInt(serial)) throw invalid('serial must be a positive whole number');
  if (!isNonNegativeInt(revision)) throw invalid('revision must be a whole number, 0 or more');
  const base = `${packageCode}/${layerCode}/${String(serial).padStart(4, '0')}`;
  return revision === 0 ? base : `${base}/R${revision}`;
}

/**
 * The next `count` revision numbers after the highest one in the tree.
 * nextRevisionNumbers(2, 2) -> [3, 4]
 * @param {number} maxRevisionInTree highest revision already used in the tree (0 or more)
 * @param {number} count how many new revisions are created at once (1 or more)
 * @returns {ReadonlyArray<number>}
 */
export function nextRevisionNumbers(maxRevisionInTree, count) {
  if (!isNonNegativeInt(maxRevisionInTree)) {
    throw invalid('maxRevisionInTree must be a whole number, 0 or more');
  }
  if (!isPositiveInt(count)) throw invalid('count must be a positive whole number');
  return Object.freeze(Array.from({ length: count }, (_, i) => maxRevisionInTree + 1 + i));
}

/**
 * Checks BR-32: the approved range is a PROPER sub-range of the RFI range.
 * @param {import('./types.js').Range} rfiRange
 * @param {import('./types.js').Range} approvedRange
 * @throws {DomainError} INVALID_RANGE for a malformed range; VALIDATION when the
 *   approved range is not inside the RFI range or is the whole range
 */
export function validatePartialApproval(rfiRange, approvedRange) {
  if (!isRange(rfiRange)) {
    throw new DomainError(ERROR_CODES.INVALID_RANGE, 'The RFI range is not a valid range');
  }
  if (!isRange(approvedRange)) {
    throw new DomainError(ERROR_CODES.INVALID_RANGE, 'The approved range is not a valid range');
  }
  const details = { rfiRange, approvedRange };
  if (!contains(rfiRange, approvedRange)) {
    throw invalid(
      `The approved part ${formatRange(approvedRange)} must lie within the RFI range ${formatRange(rfiRange)}`,
      details,
    );
  }
  if (approvedRange.start === rfiRange.start && approvedRange.end === rfiRange.end) {
    throw invalid(
      `Approving the whole range ${formatRange(rfiRange)} is a full approval, not a partial one`,
      details,
    );
  }
}

/**
 * The leftover pieces of a partial approval, in chainage order:
 * one for a prefix or suffix approval, two for a middle approval.
 * splitLeftovers([1000,5000), [2000,3500)) -> [[1000,2000), [3500,5000)]
 * @param {import('./types.js').Range} rfiRange
 * @param {import('./types.js').Range} approvedRange
 * @returns {ReadonlyArray<import('./types.js').Range>} frozen ranges
 */
export function splitLeftovers(rfiRange, approvedRange) {
  validatePartialApproval(rfiRange, approvedRange);
  return subtract([rfiRange], [approvedRange]);
}

// ---------- planning the new revision rows ----------

function checkParent(parent) {
  if (parent === null || typeof parent !== 'object') throw invalid('A parent RFI is required');
  if (!isText(parent.id)) throw invalid('The parent RFI needs a text id');
  if (!isText(parent.rootId)) throw invalid('The parent RFI needs a text rootId');
  for (const field of ['packageId', 'layerId', 'serial', 'companyId']) {
    if (!isPositiveInt(parent[field])) {
      throw invalid(`The parent RFI needs ${field} as a positive whole number`);
    }
  }
  if (!isNonNegativeInt(parent.revision)) {
    throw invalid('The parent RFI needs revision as a whole number, 0 or more');
  }
  if (!isRange(parent.range)) throw invalid('The parent RFI has an invalid range');
}

/** Ranges of the new revisions for each origin (BR-22). */
function childRanges(parent, origin, { approvedRange, range, originRevocationId }) {
  if (origin === RFI_ORIGIN.PARTIAL_LEFTOVER) {
    return splitLeftovers(parent.range, approvedRange);
  }
  if (origin === RFI_ORIGIN.REJECTION_REVISION) {
    // starts with the parent's range; the contractor may shrink it in DRAFT
    return [parent.range];
  }
  if (origin === RFI_ORIGIN.REVOCATION_REWORK) {
    if (!isText(originRevocationId)) {
      throw invalid('A rework revision needs the originRevocationId of its revocation');
    }
    if (!isRange(range)) {
      throw new DomainError(ERROR_CODES.INVALID_RANGE, 'The revoked range is not a valid range');
    }
    if (!contains(parent.range, range)) {
      throw invalid(
        `The revoked range ${formatRange(range)} must lie within the RFI range ${formatRange(parent.range)}`,
      );
    }
    return [range];
  }
  throw invalid(`Revisions cannot have origin ${JSON.stringify(origin)}`, { origin });
}

/**
 * Describes the new revision rows to create from a parent RFI (they are not
 * persisted here). Each child is a DRAFT in the parent's tree, with the next
 * free revision numbers in chainage order.
 *
 * Per origin (BR-21, BR-22):
 *   PARTIAL_LEFTOVER   needs approvedRange; one child per leftover piece
 *   REJECTION_REVISION one child with the parent's range
 *   REVOCATION_REWORK  needs range (the revoked range) and originRevocationId
 *
 * @param {{
 *   parent: import('./types.js').Rfi,
 *   origin: string,
 *   maxRevisionInTree: number,
 *   approvedRange?: import('./types.js').Range,
 *   range?: import('./types.js').Range,
 *   originRevocationId?: string,
 * }} input
 * @returns {ReadonlyArray<object>} frozen child descriptions (no id or version yet)
 */
export function planRevisionChildren(input) {
  if (input === null || typeof input !== 'object') throw invalid('An input object is required');
  const { parent, origin, maxRevisionInTree } = input;
  checkParent(parent);
  if (!isNonNegativeInt(maxRevisionInTree) || maxRevisionInTree < parent.revision) {
    throw invalid('maxRevisionInTree must be a whole number, at least the parent revision', {
      maxRevisionInTree,
      parentRevision: parent.revision,
    });
  }

  const ranges = childRanges(parent, origin, input);
  const revisions = nextRevisionNumbers(maxRevisionInTree, ranges.length);
  return Object.freeze(
    ranges.map((range, i) =>
      Object.freeze({
        packageId: parent.packageId,
        layerId: parent.layerId,
        companyId: parent.companyId,
        serial: parent.serial,
        revision: revisions[i],
        parentId: parent.id,
        rootId: parent.rootId,
        origin,
        originRevocationId:
          origin === RFI_ORIGIN.REVOCATION_REWORK ? input.originRevocationId : null,
        status: RFI_STATUS.DRAFT,
        range: makeRange(range.start, range.end),
      }),
    ),
  );
}
