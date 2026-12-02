// "As of" values for the history-replay reads (?asOf=ISO date-time). An
// empty picker means "now" (the server's clock, which may be the dev clock):
// no asOf is sent at all.
import { istLocalToIso } from './format.js';

/** Today's date in IST ("2026-12-02"), from the browser clock. */
export function todayIst(now = Date.now()) {
  return new Date(now + 330 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * A date picker value to asOf: the end of that day in IST. Today or later
 * means "now" (undefined): the end of today has not happened yet.
 * @returns {string | undefined}
 */
export function dateToAsOf(date, now = Date.now()) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  if (date >= todayIst(now)) return undefined;
  return `${date}T23:59:59+05:30`;
}

/** A datetime-local picker value (IST wall clock) to asOf; empty = now. */
export function localToAsOf(value) {
  return istLocalToIso(value ?? '') ?? undefined;
}
