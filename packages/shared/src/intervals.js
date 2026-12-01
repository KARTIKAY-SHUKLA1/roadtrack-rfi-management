// Interval arithmetic on chainage ranges.
//
// A Range is { start, end } in integer metres, HALF-OPEN: [start, end).
// It contains every metre m with start <= m < end, so its length is
// end - start, and [10000,10500) and [10500,10700) TOUCH but do NOT overlap.
//
// A "range list" is an array of Ranges that may be unsorted, overlapping or
// touching. Every list operation first normalizes its inputs, so callers can
// pass raw data. Results are always NORMALIZED: sorted by start, with no
// overlapping or touching neighbours, so each metre is represented once.
//
// All functions are pure: they never mutate their inputs and always return
// new, frozen ranges.

import { MAX_CHAINAGE_M } from './chainage.js';

/** Raised when a value is not a valid half-open range. */
export class IntervalError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IntervalError';
    this.code = 'INVALID_RANGE';
  }
}

function show(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function assertRange(range) {
  if (range === null || typeof range !== 'object' || Array.isArray(range)) {
    throw new IntervalError(`Range must be an object { start, end }, got ${show(range)}`);
  }
  const { start, end } = range;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new IntervalError(
      `Range start and end must be whole numbers of metres, got ${show(range)}`,
    );
  }
  if (start < 0 || end > MAX_CHAINAGE_M) {
    throw new IntervalError(
      `Range must lie between 0 and ${MAX_CHAINAGE_M} metres, got ${show(range)}`,
    );
  }
  if (start >= end) {
    throw new IntervalError(
      `Range start must be before its end (minimum length 1 m), got ${show(range)}`,
    );
  }
}

function assertList(list, name) {
  if (!Array.isArray(list)) {
    throw new IntervalError(`${name} must be an array of ranges, got ${show(list)}`);
  }
  list.forEach(assertRange);
}

const freezeRange = (start, end) => Object.freeze({ start, end });

/**
 * Creates a validated, frozen half-open range [start, end).
 * Requires whole metres with 0 <= start < end <= 999 999.
 * @param {number} start first metre included
 * @param {number} end first metre NOT included
 * @returns {{ start: number, end: number }}
 * @throws {IntervalError}
 */
export function makeRange(start, end) {
  assertRange({ start, end });
  return freezeRange(start, end);
}

/** True when the value is a valid range (never throws). */
export function isRange(value) {
  try {
    assertRange(value);
    return true;
  } catch {
    return false;
  }
}

/** Length of one range in metres. */
export function rangeLength(range) {
  assertRange(range);
  return range.end - range.start;
}

/**
 * Sorts and merges a range list so every metre appears exactly once.
 * Overlapping AND touching ranges are merged: [0,10) + [10,20) -> [0,20).
 * @param {Array<{start:number,end:number}>} list
 * @returns {ReadonlyArray<{start:number,end:number}>} normalized, frozen
 */
export function normalize(list) {
  assertList(list, 'Range list');
  const sorted = [...list].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const { start, end } of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
    } else {
      merged.push({ start, end });
    }
  }
  return Object.freeze(merged.map(({ start, end }) => freezeRange(start, end)));
}

/** Every metre in a or b (each counted once). */
export function union(a, b) {
  assertList(a, 'First range list');
  assertList(b, 'Second range list');
  return normalize([...a, ...b]);
}

/** Every metre in both a and b. */
export function intersect(a, b) {
  const left = normalize(a);
  const right = normalize(b);
  const result = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const start = Math.max(left[i].start, right[j].start);
    const end = Math.min(left[i].end, right[j].end);
    if (start < end) result.push(freezeRange(start, end));
    // advance whichever range finishes first
    if (left[i].end < right[j].end) i += 1;
    else j += 1;
  }
  return Object.freeze(result);
}

/**
 * Every metre in a that is NOT in b (set difference a minus b).
 * Because b is normalized first, overlapping pieces of b are removed once;
 * a metre is never subtracted twice.
 * Example: subtract([[10000,11000)], [[10000,10500),[10700,11000)]) -> [[10500,10700)]
 */
export function subtract(a, b) {
  const left = normalize(a);
  const right = normalize(b);
  const result = [];
  let j = 0;
  for (const piece of left) {
    let cursor = piece.start;
    // skip b-ranges that end before this piece starts
    while (j < right.length && right[j].end <= cursor) j += 1;
    let k = j;
    while (k < right.length && right[k].start < piece.end) {
      if (right[k].start > cursor) result.push(freezeRange(cursor, right[k].start));
      cursor = Math.max(cursor, right[k].end);
      if (cursor >= piece.end) break;
      k += 1;
    }
    if (cursor < piece.end) result.push(freezeRange(cursor, piece.end));
  }
  return Object.freeze(result);
}

/** Total metres covered by a list, counting overlaps once. */
export function totalLength(list) {
  return normalize(list).reduce((sum, { start, end }) => sum + (end - start), 0);
}

/**
 * True when two ranges share at least one metre.
 * Touching ranges ([0,10) and [10,20)) do NOT overlap.
 */
export function overlaps(a, b) {
  assertRange(a);
  assertRange(b);
  return a.start < b.end && b.start < a.end;
}

/** True when every metre of inner lies within outer (a range contains itself). */
export function contains(outer, inner) {
  assertRange(outer);
  assertRange(inner);
  return outer.start <= inner.start && inner.end <= outer.end;
}
