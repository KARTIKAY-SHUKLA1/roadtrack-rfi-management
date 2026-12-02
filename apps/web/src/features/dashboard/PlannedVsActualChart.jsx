// Planned vs actual, one small line chart per layer (hand-written SVG, no
// chart library): planned cumulative km (dashed) against actual cumulative
// km done (solid) at each month end, the current month marked. All layers
// share one y scale so they can be compared at a glance. Every chart has an
// accessible name, per-month tooltips and a table alternative.
import { formatKm, formatMonth } from '../../lib/format.js';

const W = 320;
const H = 150;
const PAD = { left: 34, right: 10, top: 10, bottom: 22 };
const PLANNED = '#64748b'; // slate-500
const ACTUAL = '#0369a1'; // sky-700

/** A round axis maximum (1, 2, 5 × 10^n) at or above `value`. */
export function niceMax(value) {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * power >= value) return step * power;
  return 10 * power;
}

export function DaysBehindBadge({ layer }) {
  if (layer.daysBehind === null || layer.daysBehind === undefined) {
    return (
      <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 ring-1 ring-inset ring-slate-300">
        No plan
      </span>
    );
  }
  if (layer.daysBehind === 0) {
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800 ring-1 ring-inset ring-emerald-300">
        On plan
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-800 ring-1 ring-inset ring-rose-300">
      {layer.daysBehind} day{layer.daysBehind === 1 ? '' : 's'} behind
    </span>
  );
}

export function ChartLegend() {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-700" aria-label="Chart legend">
      <li className="inline-flex items-center gap-1.5">
        <svg width="22" height="8" aria-hidden="true">
          <line
            x1="0"
            y1="4"
            x2="22"
            y2="4"
            stroke={PLANNED}
            strokeWidth="2"
            strokeDasharray="4 3"
          />
        </svg>
        Planned (cumulative)
      </li>
      <li className="inline-flex items-center gap-1.5">
        <svg width="22" height="8" aria-hidden="true">
          <line x1="0" y1="4" x2="22" y2="4" stroke={ACTUAL} strokeWidth="2" />
        </svg>
        Actual: km done (cumulative)
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="h-3 w-3 rounded-sm bg-indigo-100 ring-1 ring-indigo-300"
        />
        Current month
      </li>
    </ul>
  );
}

const path = (points) =>
  points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

/**
 * @param {{ layer: object, name: string, yMax: number, currentMonth: string }} props
 *   layer: one entry of planned-vs-actual .layers
 */
export function LayerChart({ layer, name, yMax, currentMonth }) {
  const months = layer.months;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const step = months.length > 1 ? plotW / (months.length - 1) : 0;
  const x = (i) => PAD.left + (months.length > 1 ? i * step : plotW / 2);
  const y = (km) => PAD.top + plotH - (Math.min(km, yMax) / yMax) * plotH;
  const currentIndex = months.findIndex((m) => m.month === currentMonth);
  const planned = months.map((m, i) => [x(i), y(m.plannedCumulativeKm)]);
  const actual = months
    .map((m, i) => (m.actualCumulativeKm === null ? null : [x(i), y(m.actualCumulativeKm)]))
    .filter(Boolean);
  // first and last month always; the current month too when it does not collide
  const ends = [...new Set([0, months.length - 1])];
  const labelIdx =
    currentIndex >= 0 &&
    ends.every((j) => j === currentIndex || Math.abs(x(j) - x(currentIndex)) > 44)
      ? [...new Set([...ends, currentIndex])]
      : ends;
  const summary =
    months.length === 0
      ? `${name}: no plan.`
      : `${name}: planned ${formatKm(layer.plannedKmToDate ?? 0)} to date, actual ${formatKm(layer.actualKm)}` +
        (layer.daysBehind > 0 ? `, ${layer.daysBehind} days behind.` : ', on plan.');
  const band = Math.max(step, 16);

  if (months.length === 0) {
    return (
      <div className="flex h-[150px] items-center justify-center rounded-md border border-dashed border-slate-300 text-xs text-slate-500">
        No plan entries for this layer.
      </div>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-auto w-full"
      role="img"
      aria-label={summary}
      data-testid={`pva-chart-${layer.layer}`}
    >
      <title>{summary}</title>
      {currentIndex >= 0 && (
        <rect
          x={x(currentIndex) - band / 2}
          y={PAD.top}
          width={band}
          height={plotH}
          fill="#e0e7ff"
          stroke="#a5b4fc"
          strokeWidth="0.5"
        />
      )}
      {[0, yMax / 2, yMax].map((v) => (
        <g key={v}>
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={y(v)}
            y2={y(v)}
            stroke="#e2e8f0"
            strokeWidth="1"
          />
          <text x={PAD.left - 4} y={y(v) + 3} textAnchor="end" fontSize="9" fill="#64748b">
            {Number(v.toFixed(2))}
          </text>
        </g>
      ))}
      <text x={4} y={PAD.top + 3} fontSize="8" fill="#94a3b8">
        km
      </text>
      {labelIdx.map((i) => (
        <text
          key={i}
          x={x(i)}
          y={H - 6}
          textAnchor={
            months.length === 1
              ? 'middle'
              : i === 0
                ? 'start'
                : i === months.length - 1
                  ? 'end'
                  : 'middle'
          }
          fontSize="9"
          fill={i === currentIndex ? '#3730a3' : '#64748b'}
          fontWeight={i === currentIndex ? 600 : 400}
        >
          {formatMonth(months[i].month, { short: true })}
        </text>
      ))}
      <path d={path(planned)} fill="none" stroke={PLANNED} strokeWidth="2" strokeDasharray="5 4" />
      {actual.length > 1 && <path d={path(actual)} fill="none" stroke={ACTUAL} strokeWidth="2" />}
      {actual.map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r="3.5" fill={ACTUAL} stroke="#fff" strokeWidth="1.5" />
      ))}
      {months.map((m, i) => (
        <rect
          key={m.month}
          x={x(i) - Math.max(step, 20) / 2}
          y={PAD.top}
          width={Math.max(step, 20)}
          height={plotH}
          fill="transparent"
        >
          <title>
            {`${formatMonth(m.month)}: planned ${formatKm(m.plannedCumulativeKm)}` +
              (m.actualCumulativeKm === null ? '' : `, actual ${formatKm(m.actualCumulativeKm)}`)}
          </title>
        </rect>
      ))}
    </svg>
  );
}

/** The table alternative of all layers' charts. */
export function PlannedVsActualTable({ layers, nameOf }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full text-xs">
        <caption className="sr-only">Planned and actual cumulative km per layer and month</caption>
        <thead className="text-left text-slate-500">
          <tr>
            <th scope="col" className="py-1 pr-3">
              Layer
            </th>
            <th scope="col" className="py-1 pr-3">
              Month
            </th>
            <th scope="col" className="py-1 pr-3 text-right">
              Planned in month
            </th>
            <th scope="col" className="py-1 pr-3 text-right">
              Planned cumulative
            </th>
            <th scope="col" className="py-1 text-right">
              Actual cumulative
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 tabular-nums">
          {layers.flatMap((l) =>
            l.months.map((m) => (
              <tr key={`${l.layerId}-${m.month}`}>
                <th scope="row" className="py-1 pr-3 text-left font-medium">
                  {nameOf(l)}
                </th>
                <td className="py-1 pr-3">{formatMonth(m.month)}</td>
                <td className="py-1 pr-3 text-right">{formatKm(m.plannedKm)}</td>
                <td className="py-1 pr-3 text-right">{formatKm(m.plannedCumulativeKm)}</td>
                <td className="py-1 text-right">
                  {m.actualCumulativeKm === null ? '—' : formatKm(m.actualCumulativeKm)}
                </td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </div>
  );
}
