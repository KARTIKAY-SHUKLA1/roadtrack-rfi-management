// Monthly plan upload (project manager, BR-42): rows of layer × month × km,
// typed in or pasted as CSV lines "layer,YYYY-MM,km". Each upload becomes a
// new active plan version; older versions are kept and listed. The server
// validates the plan (unknown layer, duplicate month…) and its issues are
// shown verbatim.
import { useState } from 'react';
import { Button } from '../../components/Button.jsx';
import { TextAreaField } from '../../components/Field.jsx';
import { Card, ErrorAlert, Loading, SuccessNote } from '../../components/Feedback.jsx';
import { formatDateTime, formatKm } from '../../lib/format.js';
import { usePlans, useUploadPlan } from '../reports/api.js';

const CONTROL =
  'block w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm shadow-xs focus:outline-2 focus:outline-sky-600';

let nextKey = 1;
const row = (layer = '', month = '', km = '') => ({ key: nextKey++, layer, month, km });

/** "GSB,2026-12,1.5" lines to rows; returns { rows, errors }. */
export function parsePlanCsv(text) {
  const rows = [];
  const errors = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    const parts = line.split(/[,;\t]/).map((p) => p.trim());
    if (/^layer$/i.test(parts[0])) return; // a header line
    const [layer, month, km] = parts;
    if (parts.length !== 3 || !layer || !/^\d{4}-\d{2}$/.test(month) || !/^\d+(\.\d+)?$/.test(km)) {
      errors.push(`Line ${i + 1}: "${line}" is not layer,YYYY-MM,km`);
      return;
    }
    rows.push(row(layer.toUpperCase(), month, km));
  });
  return { rows, errors };
}

const rowError = (r) => {
  if (!r.layer) return 'Choose a layer.';
  if (!/^\d{4}-\d{2}$/.test(r.month)) return 'Choose a month.';
  if (r.km === '' || !Number.isFinite(Number(r.km)) || Number(r.km) < 0)
    return 'Enter planned km (0 or more).';
  return null;
};

function PlanHistory({ plans }) {
  const { active, versions } = plans;
  return (
    <div className="space-y-3 text-sm">
      {active ? (
        <p>
          Active plan: <strong>version {active.version}</strong>, uploaded{' '}
          {formatDateTime(active.uploadedAt)}
          {active.uploadedBy && ` by ${active.uploadedBy.name}`} ({active.entries.length} entries,{' '}
          {formatKm(active.entries.reduce((sum, e) => sum + e.plannedKm, 0))} in total).
        </p>
      ) : (
        <p className="text-slate-600">No plan has been uploaded for this package yet.</p>
      )}
      {versions.length > 1 && (
        <details>
          <summary className="cursor-pointer text-sky-800">
            All versions ({versions.length})
          </summary>
          <ul className="mt-2 space-y-1 text-xs text-slate-600">
            {versions.map((v) => (
              <li key={v.id}>
                v{v.version} · {formatDateTime(v.uploadedAt)}
                {v.uploadedBy && ` · ${v.uploadedBy.name}`}
                {v.isActive && (
                  <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800 ring-1 ring-emerald-300">
                    active
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function PlanUploadPanel({ packageId, layers }) {
  const plans = usePlans(packageId);
  const upload = useUploadPlan(packageId);
  const [rows, setRows] = useState(() => [row()]);
  const [csv, setCsv] = useState('');
  const [csvErrors, setCsvErrors] = useState([]);
  const [attempted, setAttempted] = useState(false);
  const [done, setDone] = useState(null);

  const update = (key, field) => (e) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, [field]: e.target.value } : r)));
  const filled = rows.filter((r) => r.layer || r.month || r.km !== '');
  const invalid = filled.some((r) => rowError(r) !== null);

  function addCsv() {
    const parsed = parsePlanCsv(csv);
    setCsvErrors(parsed.errors);
    if (parsed.rows.length > 0) {
      setRows((rs) => [...rs.filter((r) => r.layer || r.month || r.km !== ''), ...parsed.rows]);
      if (parsed.errors.length === 0) setCsv('');
    }
  }

  function loadActive() {
    const entries = plans.data?.active?.entries ?? [];
    setRows(entries.map((e) => row(e.layer, e.month, String(e.plannedKm))));
  }

  function onSubmit(event) {
    event.preventDefault();
    setAttempted(true);
    setDone(null);
    if (filled.length === 0 || invalid) return;
    const entries = filled.map((r) => ({
      layer: r.layer,
      month: r.month,
      plannedKm: Number(r.km),
    }));
    upload.mutate(entries, {
      onSuccess: (result) => {
        setAttempted(false);
        setRows([row()]);
        setDone(`Plan version ${result.active?.version ?? ''} uploaded and now active.`);
      },
    });
  }

  return (
    <Card title="Monthly plan" id="plan-upload">
      <div className="space-y-5">
        {plans.isPending ? (
          <Loading label="Loading plans…" className="py-2" />
        ) : plans.isError ? (
          <ErrorAlert error={plans.error} title="Could not load plans" />
        ) : (
          <PlanHistory plans={plans.data} />
        )}

        <form noValidate onSubmit={onSubmit} aria-label="Upload a new plan" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">Upload a new plan version</h3>
            {plans.data?.active && (
              <Button variant="ghost" className="text-xs" onClick={loadActive}>
                Start from the active plan
              </Button>
            )}
          </div>
          <SuccessNote>{done}</SuccessNote>
          <ErrorAlert error={upload.error} title="The plan was not accepted" />
          <div className="relative overflow-x-auto">
            <table className="min-w-full text-sm">
              <caption className="sr-only">Plan entries</caption>
              <thead className="text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="py-1 pr-2">
                    Layer
                  </th>
                  <th scope="col" className="py-1 pr-2">
                    Month
                  </th>
                  <th scope="col" className="py-1 pr-2">
                    Planned km
                  </th>
                  <th scope="col" className="py-1">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const error = attempted && filled.includes(r) ? rowError(r) : null;
                  return (
                    <tr key={r.key} className="align-top">
                      <td className="py-1 pr-2">
                        <select
                          aria-label={`Layer, row ${i + 1}`}
                          className={CONTROL}
                          value={r.layer}
                          onChange={update(r.key, 'layer')}
                        >
                          <option value="">Layer…</option>
                          {layers.map((l) => (
                            <option key={l.code} value={l.code}>
                              {l.name}
                            </option>
                          ))}
                          {r.layer && !layers.some((l) => l.code === r.layer) && (
                            <option value={r.layer}>{r.layer}</option>
                          )}
                        </select>
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          type="month"
                          aria-label={`Month, row ${i + 1}`}
                          className={CONTROL}
                          value={r.month}
                          onChange={update(r.key, 'month')}
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          type="number"
                          min="0"
                          max="20"
                          step="0.001"
                          inputMode="decimal"
                          aria-label={`Planned km, row ${i + 1}`}
                          aria-invalid={error ? true : undefined}
                          className={`${CONTROL} w-28 tabular-nums`}
                          value={r.km}
                          onChange={update(r.key, 'km')}
                        />
                        {error && <p className="mt-1 text-xs font-medium text-rose-700">{error}</p>}
                      </td>
                      <td className="py-1">
                        <Button
                          variant="ghost"
                          className="px-2 py-1.5"
                          aria-label={`Remove row ${i + 1}`}
                          disabled={rows.length === 1}
                          onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                        >
                          ✕
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Button variant="secondary" onClick={() => setRows((rs) => [...rs, row()])}>
            Add row
          </Button>

          <details className="rounded-md border border-slate-200 p-3">
            <summary className="cursor-pointer text-sm font-medium text-slate-800">
              Paste CSV lines
            </summary>
            <div className="mt-3 space-y-2">
              <TextAreaField
                label="CSV (layer,YYYY-MM,km per line)"
                rows={4}
                value={csv}
                onChange={(e) => setCsv(e.target.value)}
                placeholder={'GSB,2026-12,1.5\nWMM,2027-01,2'}
                hint={`Layer codes: ${layers.map((l) => l.code).join(', ')}`}
              />
              {csvErrors.length > 0 && (
                <ul role="alert" className="list-disc pl-5 text-xs text-rose-700">
                  {csvErrors.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              )}
              <Button variant="secondary" onClick={addCsv} disabled={csv.trim() === ''}>
                Add these rows
              </Button>
            </div>
          </details>

          {attempted && filled.length === 0 && (
            <p className="text-xs font-medium text-rose-700">Add at least one plan entry.</p>
          )}
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
            <Button type="submit" busy={upload.isPending}>
              Upload plan ({filled.length} {filled.length === 1 ? 'entry' : 'entries'})
            </Button>
            <span className="text-xs text-slate-500">
              The upload becomes the active plan; earlier versions are kept.
            </span>
          </div>
        </form>
      </div>
    </Card>
  );
}
