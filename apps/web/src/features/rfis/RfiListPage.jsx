import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { RFI_STATUS, ROLES } from '@roadtrack/shared';
import { Button, buttonClass } from '../../components/Button.jsx';
import { SelectField, TextField } from '../../components/Field.jsx';
import { EmptyState, ErrorAlert, Loading, PageHeader } from '../../components/Feedback.jsx';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { STATUS_LABEL, formatDateTime, formatLength } from '../../lib/format.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { useLayers, usePackages, useRfiList } from './api.js';
import { checkRange } from './chainage.js';

const FILTER_KEYS = ['packageId', 'layerId', 'status', 'from', 'to'];

/** Filters live in the URL (?packageId=…), so a filtered list can be bookmarked or shared. */
function filtersFrom(params) {
  const filters = {};
  for (const key of FILTER_KEYS) {
    const value = params.get(key);
    if (value) filters[key] = value;
  }
  return filters;
}

function FilterForm({ initial, packages, layers, onApply }) {
  const [draft, setDraft] = useState(() => ({
    packageId: '',
    layerId: '',
    status: '',
    from: '',
    to: '',
    ...initial,
  }));
  const [checked, setChecked] = useState(false);
  const set = (key) => (e) => setDraft((d) => ({ ...d, [key]: e.target.value }));

  const { fromError, toError } = checkRange(draft.from, draft.to);
  const onlyOne = (draft.from.trim() === '') !== (draft.to.trim() === '');
  const pairError = onlyOne ? 'Give both ends of the chainage range, or neither.' : null;
  const invalid = Boolean(fromError || toError || pairError);

  function onSubmit(event) {
    event.preventDefault();
    setChecked(true);
    if (invalid) return;
    onApply({ ...draft, from: draft.from.trim(), to: draft.to.trim() });
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Filter RFIs"
      className="mb-6 grid grid-cols-2 gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-xs md:grid-cols-3 lg:grid-cols-6"
    >
      <SelectField label="Package" value={draft.packageId} onChange={set('packageId')}>
        <option value="">All packages</option>
        {packages.map((p) => (
          <option key={p.id} value={String(p.id)}>
            {p.code} · {p.name}
          </option>
        ))}
      </SelectField>
      <SelectField label="Layer" value={draft.layerId} onChange={set('layerId')}>
        <option value="">All layers</option>
        {layers.map((l) => (
          <option key={l.id} value={String(l.id)}>
            {l.name}
          </option>
        ))}
      </SelectField>
      <SelectField label="Status" value={draft.status} onChange={set('status')}>
        <option value="">Any status</option>
        {Object.values(RFI_STATUS).map((s) => (
          <option key={s} value={s}>
            {STATUS_LABEL[s]}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Chainage from"
        placeholder="10+000"
        inputMode="numeric"
        value={draft.from}
        onChange={set('from')}
        error={checked || draft.from ? fromError : null}
        inputClassName="font-mono"
      />
      <TextField
        label="Chainage to"
        placeholder="10+500"
        inputMode="numeric"
        value={draft.to}
        onChange={set('to')}
        error={(checked || draft.to ? toError : null) ?? (checked ? pairError : null)}
        inputClassName="font-mono"
      />
      <div className="col-span-2 flex items-end gap-2 md:col-span-1">
        <Button type="submit">Apply</Button>
        <Button
          variant="ghost"
          onClick={() => onApply({})}
          disabled={Object.keys(initial).length === 0}
        >
          Reset
        </Button>
      </div>
    </form>
  );
}

function RfiTable({ rfis }) {
  const navigate = useNavigate();
  return (
    <div className="relative overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-xs">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <caption className="sr-only">RFIs matching the filters</caption>
        <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
          <tr>
            <th scope="col" className="px-4 py-3">
              RFI number
            </th>
            <th scope="col" className="px-4 py-3">
              Layer
            </th>
            <th scope="col" className="px-4 py-3">
              Chainage
            </th>
            <th scope="col" className="px-4 py-3 text-right">
              Length
            </th>
            <th scope="col" className="px-4 py-3">
              Status
            </th>
            <th scope="col" className="px-4 py-3">
              Updated
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rfis.map((rfi) => (
            <tr
              key={rfi.id}
              onClick={() => navigate(`/rfis/${rfi.id}`)}
              className="cursor-pointer hover:bg-slate-50"
            >
              <td className="whitespace-nowrap px-4 py-3 font-mono text-xs">
                <Link
                  to={`/rfis/${rfi.id}`}
                  onClick={(e) => e.stopPropagation()}
                  className="font-medium text-sky-800 underline underline-offset-2 hover:decoration-2 focus-visible:outline-2 focus-visible:outline-sky-600"
                >
                  {rfi.number}
                </Link>
              </td>
              <td className="px-4 py-3">{rfi.layer.name}</td>
              <td className="whitespace-nowrap px-4 py-3 font-mono text-xs">
                {rfi.chainage.from} – {rfi.chainage.to}
              </td>
              <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">
                {formatLength(rfi.lengthM)}
              </td>
              <td className="px-4 py-3">
                <StatusBadge status={rfi.status} />
              </td>
              <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                {formatDateTime(rfi.updatedAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RfiListPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const filters = filtersFrom(params);
  const packages = usePackages();
  const layers = useLayers();
  const list = useRfiList(filters);
  const filtered = Object.keys(filters).length > 0;

  return (
    <>
      <PageHeader
        title="RFIs"
        subtitle="Requests for inspection, by package, layer and chainage."
        actions={
          user?.role === ROLES.CONTRACTOR && (
            <Link to="/rfis/new" className={buttonClass('primary')}>
              Raise RFI
            </Link>
          )
        }
      />
      <FilterForm
        key={params.toString()}
        initial={filters}
        packages={packages.data ?? []}
        layers={layers.data ?? []}
        onApply={(next) => setParams(filtersFrom(new URLSearchParams(next)))}
      />
      <ErrorAlert error={packages.error} title="Could not load packages" className="mb-4" />
      {list.isPending ? (
        <Loading label="Loading RFIs…" />
      ) : list.isError ? (
        <ErrorAlert error={list.error} title="Could not load RFIs" />
      ) : list.data.rfis.length === 0 ? (
        <EmptyState title={filtered ? 'No RFIs match these filters' : 'No RFIs yet'}>
          {filtered
            ? 'Try widening the filters or reset them.'
            : user?.role === ROLES.CONTRACTOR
              ? 'Raise the first RFI for your package.'
              : 'RFIs raised by contractors will appear here.'}
        </EmptyState>
      ) : (
        <>
          <p className="mb-2 text-sm text-slate-500" aria-live="polite">
            {list.data.rfis.length} RFI{list.data.rfis.length === 1 ? '' : 's'}
            {list.data.truncated && ' (only the first results are shown; narrow the filters)'}
          </p>
          <RfiTable rfis={list.data.rfis} />
        </>
      )}
    </>
  );
}
