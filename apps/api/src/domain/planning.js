// Planned against actual (ARCHITECTURE §10 "Planned vs actual", BR-42).
//
// A plan gives, per layer, the metres planned in each calendar month
// (incremental). Months are calendar months in IST (UTC+05:30, no daylight
// saving), the project's display time zone. The planned cumulative curve
// rises linearly within each month:
//   planned(t) = metres of every earlier month + this month's metres x the
//                fraction of the month elapsed at t
// Days behind = t - the moment the planned curve reached the actual
// certified metres; 0 when the layer is on or ahead of plan.

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** True for "YYYY-MM". */
export const isMonth = (value) => typeof value === 'string' && MONTH.test(value);

/** Start of a "YYYY-MM" month in IST, as epoch ms. */
export function monthStart(month) {
  if (!isMonth(month)) throw new TypeError(`month must be YYYY-MM, got ${JSON.stringify(month)}`);
  const [, y, m] = MONTH.exec(month);
  return Date.UTC(Number(y), Number(m) - 1, 1) - IST_OFFSET_MS;
}

/** The "YYYY-MM" after `month`. */
export function nextMonth(month) {
  const [, y, m] = MONTH.exec(month);
  const n = Number(y) * 12 + Number(m); // m is 1-based, so n is next month's index
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
}

/** The month (IST) containing epoch ms `t`, as "YYYY-MM". */
export function monthOf(t) {
  const d = new Date(t + IST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Entries sorted by month, each with its start, end and the cumulative before it. */
function timeline(entries) {
  // months are unique per layer (the upload refuses duplicates)
  const sorted = [...entries].sort((a, b) => a.month.localeCompare(b.month));
  let before = 0;
  return sorted.map((e) => {
    const row = {
      month: e.month,
      plannedM: e.plannedM,
      start: monthStart(e.month),
      end: monthStart(nextMonth(e.month)),
      before,
    };
    before += e.plannedM;
    return row;
  });
}

/**
 * Planned cumulative metres at epoch ms `t` (linear within a month).
 * @param {ReadonlyArray<{ month: string, plannedM: number }>} entries one layer's plan
 */
export function plannedCumulativeAt(entries, t) {
  let total = 0;
  for (const row of timeline(entries)) {
    if (t >= row.end) total = row.before + row.plannedM;
    else if (t > row.start) {
      return row.before + (row.plannedM * (t - row.start)) / (row.end - row.start);
    }
  }
  return total;
}

/**
 * The earliest moment the planned cumulative curve reaches `metres`; the
 * plan's start for 0 or less; null when the plan never reaches it.
 */
export function dateReaching(entries, metres) {
  const rows = timeline(entries);
  if (rows.length === 0) return null;
  if (metres <= 0) return rows[0].start;
  for (const row of rows) {
    const after = row.before + row.plannedM;
    if (after >= metres && row.plannedM > 0) {
      return row.start + ((metres - row.before) / row.plannedM) * (row.end - row.start);
    }
  }
  return null;
}

/**
 * Whole days a layer is behind plan at `now` (0 when on or ahead of plan,
 * null without a plan for the layer).
 * @param {ReadonlyArray<{ month: string, plannedM: number }>} entries
 * @param {number} actualM certified metres at `now`
 * @param {number} now epoch ms
 */
export function daysBehind(entries, actualM, now) {
  if (entries.length === 0) return null;
  if (plannedCumulativeAt(entries, now) <= actualM) return 0;
  const reached = dateReaching(entries, actualM); // always found: the plan exceeds actualM by now
  return Math.max(0, Math.floor((now - reached) / DAY_MS));
}
