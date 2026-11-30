// Chainage: distance along the road, written "km+mmm" (e.g. 12+300 = 12 300 m).
// Internally every chainage is an integer number of metres, which avoids
// floating-point drift (0.1 + 0.2 !== 0.3, but 100 + 200 === 300).
//
// Accepted text (decision D5):
//   - surrounding whitespace is ignored ("  10+500 " is fine);
//   - kilometres: 1 to 3 digits, no leading zeros except a single "0";
//   - metres: exactly 3 digits;
//   - nothing else: no signs, decimals, inner spaces or other separators.
// Package bounds (0+000 to 20+000) are a business rule checked elsewhere;
// this module only converts between text and metres.

/** Length of every construction package in metres (0+000 to 20+000). */
export const PACKAGE_LENGTH_M = 20_000;

/** Largest chainage the km+mmm format can express (999+999). */
export const MAX_CHAINAGE_M = 999_999;

const CHAINAGE_PATTERN = /^(0|[1-9]\d{0,2})\+(\d{3})$/;

/** Raised when text or a number cannot be treated as a chainage. */
export class ChainageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ChainageError';
    this.code = 'INVALID_CHAINAGE';
  }
}

/**
 * Converts "km+mmm" text to integer metres.
 * @param {string} text e.g. "10+500"
 * @returns {number} metres, e.g. 10500
 * @throws {ChainageError} when the text is not a valid chainage
 */
export function parseChainage(text) {
  if (typeof text !== 'string') {
    throw new ChainageError(`Chainage must be text in km+mmm form, got ${typeof text}`);
  }
  const match = CHAINAGE_PATTERN.exec(text.trim());
  if (!match) {
    throw new ChainageError(
      `"${text}" is not a valid chainage; use km+mmm with exactly three metre digits, e.g. 10+500`,
    );
  }
  return Number(match[1]) * 1000 + Number(match[2]);
}

/**
 * Converts integer metres to "km+mmm" text.
 * @param {number} metres e.g. 10500
 * @returns {string} e.g. "10+500"
 * @throws {ChainageError} for non-integers, negatives or values above 999+999
 */
export function formatChainage(metres) {
  if (!Number.isSafeInteger(metres) || metres < 0 || metres > MAX_CHAINAGE_M) {
    throw new ChainageError(
      `Chainage must be a whole number of metres between 0 and ${MAX_CHAINAGE_M}, got ${String(metres)}`,
    );
  }
  const km = Math.floor(metres / 1000);
  const m = metres % 1000;
  return `${km}+${String(m).padStart(3, '0')}`;
}

/**
 * Formats a half-open range [start, end) for people, e.g. "10+500 to 10+700".
 * This is the wording used in validation messages such as
 * "GSB not approved on 10+500 to 10+700".
 * @param {{ start: number, end: number }} range
 * @returns {string}
 * @throws {ChainageError} when the range is malformed or empty
 */
export function formatRange(range) {
  if (range === null || typeof range !== 'object') {
    throw new ChainageError('Range must be an object with start and end');
  }
  const { start, end } = range;
  const from = formatChainage(start);
  const to = formatChainage(end);
  if (start >= end) {
    throw new ChainageError(`Range start (${from}) must be before its end (${to})`);
  }
  return `${from} to ${to}`;
}
