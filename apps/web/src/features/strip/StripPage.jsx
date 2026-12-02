// /strip: the package as a strip (chainage × layers), as of now or any past
// moment. A chainage window zooms in; selecting a stretch lists its RFIs
// (GET /rfis?packageId&layerId&from&to) in a side panel.
import { useState } from 'react';
import { Link } from 'react-router';
import { formatChainage } from '@roadtrack/shared';
import { Button } from '../../components/Button.jsx';
import { TextField } from '../../components/Field.jsx';
import { Card, EmptyState, ErrorAlert, Loading, PageHeader } from '../../components/Feedback.jsx';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import {
  AsOfPicker,
  PackageSelect,
  ReplayBanner,
  useReportParams,
} from '../../components/ReportControls.jsx';
import { localToAsOf } from '../../lib/asOf.js';
import { formatLength } from '../../lib/format.js';
import { toQueryString } from '../../lib/query.js';
import { stripStyle } from '../../lib/statusColors.js';
import { useLayers, useRfiList } from '../rfis/api.js';
import { checkRange } from '../rfis/chainage.js';
import { useStrip } from '../reports/api.js';
import { StripChart, StripLegend } from './StripChart.jsx';

const MIN_SPAN = 100; // metres

/** The window from the URL, clamped to the extent; the whole extent by default. */
function windowOf(params, extent) {
  const from = params.get('from');
  const to = params.get('to');
  if (from && to) {
    const { range } = checkRange(from, to);
    if (range) {
      const start = Math.max(extent.start, range.start);
      const end = Math.min(extent.end, range.end);
      if (end - start >= MIN_SPAN) return { start, end };
    }
  }
  return { start: extent.start, end: extent.end };
}

function WindowControls({ extent, win, onChange }) {
  const [draft, setDraft] = useState({
    from: formatChainage(win.start),
    to: formatChainage(win.end),
  });
  const [checked, setChecked] = useState(false);
  const { range, fromError, toError } = checkRange(draft.from, draft.to);
  const whole = extent.end - extent.start;
  const quarter = whole / 4;
  const presets = [{ label: 'Whole package', start: extent.start, end: extent.end }].concat(
    [0, 1, 2, 3].map((i) => {
      const start = Math.round(extent.start + i * quarter);
      const end = Math.round(extent.start + (i + 1) * quarter);
      return { label: `${formatChainage(start)}–${formatChainage(end)}`, start, end };
    }),
  );
  const span = win.end - win.start;
  const clamp = (start, end) => {
    const len = Math.min(Math.max(end - start, MIN_SPAN), whole);
    const s = Math.min(Math.max(start, extent.start), extent.end - len);
    return { start: Math.round(s), end: Math.round(s + len) };
  };
  const zoom = (factor) => {
    const mid = (win.start + win.end) / 2;
    const half = (span * factor) / 2;
    const next = clamp(mid - half, mid + half);
    onChange(next);
  };
  const pan = (direction) =>
    onChange(clamp(win.start + direction * span * 0.5, win.end + direction * span * 0.5));

  return (
    <div className="space-y-3">
      <form
        aria-label="Chainage window"
        noValidate
        className="flex flex-wrap items-start gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setChecked(true);
          if (range) onChange(clamp(range.start, range.end));
        }}
      >
        <TextField
          label="Window from"
          className="w-32"
          inputClassName="font-mono"
          value={draft.from}
          onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))}
          error={checked || draft.from ? fromError : null}
        />
        <TextField
          label="Window to"
          className="w-32"
          inputClassName="font-mono"
          value={draft.to}
          onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
          error={checked || draft.to ? toError : null}
        />
        <Button type="submit" variant="secondary" className="mt-6">
          Show window
        </Button>
      </form>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Zoom">
        {presets.map((p) => {
          const active = p.start === win.start && p.end === win.end;
          return (
            <Button
              key={p.label}
              variant={active ? 'primary' : 'secondary'}
              className="px-2.5 py-1 text-xs"
              aria-pressed={active}
              onClick={() => onChange(p)}
            >
              {p.label}
            </Button>
          );
        })}
        <span className="mx-1 h-5 w-px bg-slate-300" aria-hidden="true" />
        <Button
          variant="secondary"
          className="px-2.5 py-1 text-xs"
          onClick={() => pan(-1)}
          disabled={win.start <= extent.start}
          aria-label="Pan left"
        >
          ←
        </Button>
        <Button
          variant="secondary"
          className="px-2.5 py-1 text-xs"
          onClick={() => zoom(0.5)}
          disabled={span <= MIN_SPAN}
          aria-label="Zoom in"
        >
          ＋
        </Button>
        <Button
          variant="secondary"
          className="px-2.5 py-1 text-xs"
          onClick={() => zoom(2)}
          disabled={span >= whole}
          aria-label="Zoom out"
        >
          −
        </Button>
        <Button
          variant="secondary"
          className="px-2.5 py-1 text-xs"
          onClick={() => pan(1)}
          disabled={win.end >= extent.end}
          aria-label="Pan right"
        >
          →
        </Button>
      </div>
    </div>
  );
}

function StretchPanel({ packageId, stretch, onClose }) {
  const list = useRfiList({
    packageId,
    layerId: String(stretch.layerId),
    from: stretch.from,
    to: stretch.to,
  });
  const style = stripStyle(stretch.status);
  return (
    <Card
      title="Selected stretch"
      id="stretch"
      actions={
        <Button
          variant="ghost"
          className="px-2 py-1 text-xs"
          onClick={onClose}
          aria-label="Close stretch panel"
        >
          ✕
        </Button>
      }
    >
      <div className="space-y-3">
        <div>
          <p className="text-sm font-semibold text-slate-900">{stretch.name}</p>
          <p className="font-mono text-xs text-slate-700">
            {stretch.from} – {stretch.to} ({formatLength(stretch.end - stretch.start)})
          </p>
          <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-slate-700">
            <span aria-hidden="true" className={`h-3 w-3 rounded-sm ${style.swatch}`} />
            {style.label} · {style.description}
          </p>
        </div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          RFIs on this stretch
        </h3>
        {list.isPending ? (
          <Loading label="Loading RFIs…" className="py-2" />
        ) : list.isError ? (
          <ErrorAlert error={list.error} title="Could not load RFIs" />
        ) : list.data.rfis.length === 0 ? (
          <p className="text-sm text-slate-500">No RFI has been raised on this stretch.</p>
        ) : (
          <ul className="space-y-2" aria-label="RFIs on the selected stretch">
            {list.data.rfis.map((rfi) => (
              <li key={rfi.id} className="rounded-md border border-slate-200 px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link
                    to={`/rfis/${rfi.id}`}
                    className="font-mono text-xs font-medium text-sky-800 underline underline-offset-2 hover:decoration-2"
                  >
                    {rfi.number}
                  </Link>
                  <StatusBadge status={rfi.status} />
                </div>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  {rfi.chainage.from} – {rfi.chainage.to}
                </p>
              </li>
            ))}
          </ul>
        )}
        <Link
          to={`/rfis${toQueryString({ packageId, layerId: stretch.layerId, from: stretch.from, to: stretch.to })}`}
          className="inline-block text-sm text-sky-800 underline underline-offset-2 hover:decoration-2"
        >
          Open in the RFI list
        </Link>
      </div>
    </Card>
  );
}

function StripTable({ rows, win }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full text-xs">
        <caption className="sr-only">Strip view as a table</caption>
        <thead className="text-left text-slate-500">
          <tr>
            <th scope="col" className="py-1 pr-3">
              Layer
            </th>
            <th scope="col" className="py-1 pr-3">
              From
            </th>
            <th scope="col" className="py-1 pr-3">
              To
            </th>
            <th scope="col" className="py-1 pr-3 text-right">
              Length
            </th>
            <th scope="col" className="py-1">
              Status
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.flatMap((row) =>
            row.segments
              .filter((s) => s.end > win.start && s.start < win.end)
              .map((s) => (
                <tr key={`${row.layerId}-${s.start}`}>
                  <th scope="row" className="py-1 pr-3 text-left font-medium">
                    {row.name}
                  </th>
                  <td className="py-1 pr-3 font-mono">{s.from}</td>
                  <td className="py-1 pr-3 font-mono">{s.to}</td>
                  <td className="py-1 pr-3 text-right tabular-nums">
                    {formatLength(s.end - s.start)}
                  </td>
                  <td className="py-1">{stripStyle(s.status).label}</td>
                </tr>
              )),
          )}
        </tbody>
      </table>
    </div>
  );
}

export function StripPage() {
  const { params, setParam, update, packages, packageId, pkg } = useReportParams();
  const when = params.get('at') ?? '';
  const asOf = localToAsOf(when);
  const strip = useStrip(packageId, asOf);
  const layers = useLayers();
  const [selected, setSelected] = useState(null);

  const nameOf = (id, code) => layers.data?.find((l) => l.id === id)?.name ?? code;
  const data = strip.data;
  const rows = data
    ? [...data.rows].reverse().map((r) => ({ ...r, name: nameOf(r.layerId, r.layer) }))
    : [];
  const extent = data?.extent ?? { start: 0, end: 20000 };
  const win = windowOf(params, extent);

  const setWindow = ({ start, end }) => {
    const whole = start === extent.start && end === extent.end;
    update({
      from: whole ? null : formatChainage(start),
      to: whole ? null : formatChainage(end),
    });
  };

  return (
    <>
      <PageHeader
        title="Strip view"
        subtitle={
          pkg
            ? `${pkg.code} · ${pkg.name}: every layer along the chainage, coloured by status.`
            : 'Every layer along the chainage, coloured by status.'
        }
      />
      <div className="mb-6 grid gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-xs md:grid-cols-2">
        <PackageSelect
          packages={packages}
          value={packageId}
          onChange={(value) => {
            setSelected(null);
            update({ packageId: value, from: null, to: null });
          }}
        />
        <AsOfPicker
          type="datetime-local"
          value={when}
          asOf={asOf}
          onChange={(value) => setParam('at', value)}
        />
      </div>
      <ErrorAlert error={packages.error} title="Could not load packages" className="mb-4" />
      <ReplayBanner asOf={asOf} />
      {packages.isSuccess && packages.data.length === 0 ? (
        <EmptyState title="No packages">You are not assigned to any package yet.</EmptyState>
      ) : strip.isPending ? (
        <Loading label="Loading strip…" />
      ) : strip.isError ? (
        <ErrorAlert error={strip.error} title="Could not load the strip" />
      ) : (
        <div className={`grid gap-6 ${selected ? 'xl:grid-cols-[1fr_20rem]' : ''}`}>
          <Card
            title={`${data.packageCode}: ${formatChainage(win.start)} to ${formatChainage(win.end)}`}
            id="strip"
          >
            <div className="space-y-4">
              <WindowControls
                key={`${win.start}-${win.end}`}
                extent={extent}
                win={win}
                onChange={setWindow}
              />
              <StripChart
                rows={rows}
                window={win}
                selected={selected}
                onSelect={(row, s) => setSelected({ layerId: row.layerId, name: row.name, ...s })}
                title={`Strip view of ${data.packageCode}, ${formatChainage(win.start)} to ${formatChainage(win.end)}, top layer first`}
              />
              <StripLegend />
              <details>
                <summary className="cursor-pointer text-sm text-sky-800">Show as a table</summary>
                <div className="mt-2">
                  <StripTable rows={rows} win={win} />
                </div>
              </details>
            </div>
          </Card>
          {selected && (
            <StretchPanel
              key={`${selected.layerId}-${selected.start}-${packageId}`}
              packageId={packageId}
              stretch={selected}
              onClose={() => setSelected(null)}
            />
          )}
        </div>
      )}
    </>
  );
}
