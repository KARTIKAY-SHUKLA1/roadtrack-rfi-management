// The strip view as hand-written SVG (ARCHITECTURE §10): chainage across,
// one row per layer (top layer at the top, Embankment at the bottom), each
// row painted with gap-free coloured segments. Segments are focusable
// buttons: hover or focus shows layer, status and stretch; click, Enter or
// Space selects the stretch (the page lists its RFIs).
import { useId, useState } from 'react';
import { formatChainage } from '@roadtrack/shared';
import { formatLength } from '../../lib/format.js';
import { STRIP_ORDER, STRIP_STYLE, stripStyle } from '../../lib/statusColors.js';

const W = 1000;
const LABEL_W = 104;
const RIGHT = 14;
const ROW_H = 30;
const ROW_GAP = 8;
const TOP = 6;
const AXIS_H = 30;
const STEPS = [10, 20, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000];

/** Tick positions (metres) for a window: at most ~10 round steps. */
export function ticksFor(start, end) {
  const length = end - start;
  const step = STEPS.find((s) => length / s <= 10) ?? STEPS.at(-1);
  const ticks = [];
  for (let t = Math.ceil(start / step) * step; t <= end; t += step) ticks.push(t);
  return ticks;
}

export const describeSegment = (row, s) =>
  `${row.name}: ${stripStyle(s.status).label}, ${s.from} to ${s.to} (${formatLength(s.end - s.start)})`;

/**
 * @param {{ rows: {layerId:number, layer:string, name:string, segments:object[]}[],
 *   window: {start:number, end:number}, selected: {layerId:number, start:number}|null,
 *   onSelect: (row, segment) => void, title: string }} props  rows top layer first
 */
export function StripChart({ rows, window: win, selected, onSelect, title }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [hover, setHover] = useState(null); // { row, segment }
  const plotW = W - LABEL_W - RIGHT;
  const span = win.end - win.start;
  const x = (m) => LABEL_W + ((m - win.start) / span) * plotW;
  const height = TOP + rows.length * (ROW_H + ROW_GAP) + AXIS_H;
  const hatch = `${uid}-at-risk`;
  const ticks = ticksFor(win.start, win.end);

  return (
    <figure className="space-y-2">
      <p className="min-h-5 text-sm text-slate-700" data-testid="strip-hover">
        {hover ? (
          <>
            <span
              aria-hidden="true"
              className={`mr-2 inline-block h-3 w-3 rounded-sm align-middle ${stripStyle(hover.segment.status).swatch}`}
            />
            {describeSegment(hover.row, hover.segment)}
          </>
        ) : (
          <span className="text-slate-500">
            Hover or tab to a stretch for details; click or press Enter to list its RFIs.
          </span>
        )}
      </p>
      <svg
        viewBox={`0 0 ${W} ${height}`}
        className="h-auto w-full select-none"
        role="group"
        aria-label={title}
        onMouseLeave={() => setHover(null)}
      >
        <title>{title}</title>
        <defs>
          <pattern
            id={hatch}
            width="7"
            height="7"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="7" height="7" fill={STRIP_STYLE.AT_RISK.fill} />
            <rect width="3" height="7" fill="#7c2d12" fillOpacity="0.55" />
          </pattern>
        </defs>
        {ticks.map((t) => (
          <line
            key={`grid-${t}`}
            x1={x(t)}
            x2={x(t)}
            y1={TOP}
            y2={height - AXIS_H + 4}
            stroke="#cbd5e1"
            strokeWidth="1"
            strokeDasharray="2 3"
          />
        ))}
        {rows.map((row, r) => {
          const y = TOP + r * (ROW_H + ROW_GAP);
          return (
            <g key={row.layerId} role="group" aria-label={`${row.name} layer`}>
              <text
                x={LABEL_W - 10}
                y={y + ROW_H / 2 + 4}
                textAnchor="end"
                fontSize="13"
                fontWeight="600"
                fill="#0f172a"
              >
                {row.name}
              </text>
              {row.segments.map((s) => {
                const s0 = Math.max(s.start, win.start);
                const s1 = Math.min(s.end, win.end);
                if (s1 <= s0) return null;
                const style = stripStyle(s.status);
                const isSelected = selected?.layerId === row.layerId && selected?.start === s.start;
                const isHover =
                  hover?.row.layerId === row.layerId && hover?.segment.start === s.start;
                const x0 = x(s0);
                const w = Math.max(x(s1) - x0 - 1, 1.5); // 1 px gap between neighbours
                const select = () => onSelect(row, s);
                return (
                  <rect
                    key={s.start}
                    role="button"
                    tabIndex={0}
                    aria-label={describeSegment(row, s)}
                    aria-pressed={isSelected}
                    data-status={s.status}
                    data-testid={`seg-${row.layer}-${s.start}`}
                    x={x0}
                    y={y}
                    width={w}
                    height={ROW_H}
                    rx="2"
                    fill={style.pattern ? `url(#${hatch})` : style.fill}
                    stroke={isSelected ? '#0f172a' : isHover ? '#334155' : 'none'}
                    strokeWidth={isSelected ? 3 : 2}
                    className="cursor-pointer outline-none focus-visible:stroke-sky-500 focus-visible:[stroke-width:4]"
                    onMouseEnter={() => setHover({ row, segment: s })}
                    onFocus={() => setHover({ row, segment: s })}
                    onBlur={() => setHover(null)}
                    onClick={select}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        select();
                      }
                    }}
                  >
                    <title>{describeSegment(row, s)}</title>
                  </rect>
                );
              })}
            </g>
          );
        })}
        <line
          x1={LABEL_W}
          x2={W - RIGHT}
          y1={height - AXIS_H + 4}
          y2={height - AXIS_H + 4}
          stroke="#64748b"
          strokeWidth="1"
        />
        {ticks.map((t, i) => (
          <g key={`tick-${t}`} aria-hidden="true">
            <line
              x1={x(t)}
              x2={x(t)}
              y1={height - AXIS_H + 4}
              y2={height - AXIS_H + 9}
              stroke="#64748b"
            />
            <text
              x={x(t)}
              y={height - 8}
              textAnchor={
                i === 0 && x(t) < LABEL_W + 20 ? 'start' : t === win.end ? 'end' : 'middle'
              }
              fontSize="11"
              fontFamily="ui-monospace, monospace"
              fill="#475569"
            >
              {formatChainage(t)}
            </text>
          </g>
        ))}
      </svg>
    </figure>
  );
}

export function StripLegend() {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-700" aria-label="Legend">
      {STRIP_ORDER.map((status) => (
        <li
          key={status}
          className="inline-flex items-center gap-1.5"
          title={STRIP_STYLE[status].description}
        >
          <span
            aria-hidden="true"
            className={`h-3.5 w-5 rounded-sm ring-1 ring-black/10 ${STRIP_STYLE[status].swatch}`}
          />
          <span>
            <span className="font-medium">{STRIP_STYLE[status].label}</span>
            <span className="hidden text-slate-500 md:inline">
              {' '}
              · {STRIP_STYLE[status].description}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
