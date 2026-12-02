import { formatChainage } from '@roadtrack/shared';
import { formatLength } from '../lib/format.js';

const pct = (value, whole) => `${(value / whole) * 100}%`;
const describe = (r) => `${formatChainage(r.start)} to ${formatChainage(r.end)}`;

/**
 * The RFI's range as a bar: the approved part green, the parts that go back
 * to the contractor (as new DRAFT revisions) hatched red. A preview only: the
 * server decides what is actually approved.
 * @param {{ range: {start:number,end:number}, approved: {start:number,end:number} }} props
 */
export function ChainageBar({ range, approved }) {
  const whole = range.end - range.start;
  const leftovers = [];
  if (approved.start > range.start) leftovers.push({ start: range.start, end: approved.start });
  if (approved.end < range.end) leftovers.push({ start: approved.end, end: range.end });
  const summary =
    `Approved ${describe(approved)} (${formatLength(approved.end - approved.start)}); ` +
    (leftovers.length > 0
      ? `back to the contractor: ${leftovers.map(describe).join(' and ')}`
      : 'nothing goes back to the contractor');

  return (
    <figure className="space-y-2" data-testid="partial-preview">
      <div
        role="img"
        aria-label={summary}
        className="relative h-7 w-full overflow-hidden rounded-md bg-slate-100 ring-1 ring-slate-300"
      >
        {leftovers.map((r) => (
          <div
            key={r.start}
            className="absolute inset-y-0 bg-rose-200 bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(190,18,60,0.3)_6px_9px)]"
            style={{ left: pct(r.start - range.start, whole), width: pct(r.end - r.start, whole) }}
          />
        ))}
        <div
          className="absolute inset-y-0 bg-emerald-500"
          style={{
            left: pct(approved.start - range.start, whole),
            width: pct(approved.end - approved.start, whole),
          }}
        />
      </div>
      <div className="flex justify-between font-mono text-xs text-slate-500" aria-hidden="true">
        <span>{formatChainage(range.start)}</span>
        <span>{formatChainage(range.end)}</span>
      </div>
      <figcaption className="flex flex-col gap-1 text-xs text-slate-700 sm:flex-row sm:flex-wrap sm:gap-x-4">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 rounded-sm bg-emerald-500" />
          Approved: {describe(approved)} ({formatLength(approved.end - approved.start)})
        </span>
        {leftovers.map((r) => (
          <span key={r.start} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="h-3 w-3 rounded-sm bg-rose-300" />
            Back to contractor as a new revision: {describe(r)} ({formatLength(r.end - r.start)})
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
