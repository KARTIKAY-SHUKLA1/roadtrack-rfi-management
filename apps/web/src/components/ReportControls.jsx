// Controls shared by the report screens (dashboard, strip view): the package
// and the "as of" moment, both kept in the URL so a view can be bookmarked
// or shared ("the strip as it was on 15 Nov").
import { useSearchParams } from 'react-router';
import { usePackages } from '../features/rfis/api.js';
import { formatDateTime } from '../lib/format.js';
import { Button } from './Button.jsx';
import { SelectField, TextField } from './Field.jsx';

/**
 * The selected package (?packageId=, default the first visible one) and the
 * other URL parameters.
 */
export function useReportParams() {
  const [params, setParams] = useSearchParams();
  const packages = usePackages();
  const list = packages.data ?? [];
  const requested = params.get('packageId');
  const packageId =
    requested && list.some((p) => String(p.id) === requested)
      ? requested
      : list.length > 0
        ? String(list[0].id)
        : (requested ?? '');
  /** Sets several URL parameters at once; empty values are removed. */
  const update = (values) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) {
      if (value === '' || value === null || value === undefined) next.delete(key);
      else next.set(key, value);
    }
    setParams(next, { replace: true });
  };
  const setParam = (key, value) => update({ [key]: value });
  return {
    params,
    setParam,
    update,
    packages,
    packageId,
    pkg: list.find((p) => String(p.id) === packageId),
  };
}

export function PackageSelect({ packages, value, onChange, className = '' }) {
  return (
    <SelectField
      label="Package"
      className={className}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={packages.isPending}
    >
      {packages.isPending && <option value="">Loading…</option>}
      {(packages.data ?? []).map((p) => (
        <option key={p.id} value={String(p.id)}>
          {p.code} · {p.name}
        </option>
      ))}
    </SelectField>
  );
}

/**
 * "As of" picker: empty means now (live). type "date" (end of that day,
 * IST) or "datetime-local" (IST wall clock).
 */
export function AsOfPicker({ value, onChange, type = 'date', asOf, className = '' }) {
  return (
    <div className={`flex items-end gap-2 ${className}`}>
      <TextField
        type={type}
        label={type === 'date' ? 'As of date (IST)' : 'As of (IST)'}
        className="flex-1"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        hint={
          value === ''
            ? 'Showing now (live).'
            : asOf
              ? `History replay: ${formatDateTime(asOf)}`
              : 'Today: showing now (live).'
        }
      />
      <Button
        variant="secondary"
        className="mb-5"
        disabled={value === ''}
        onClick={() => onChange('')}
      >
        Now
      </Button>
    </div>
  );
}

/** A banner making clear the screen shows the past, not now. */
export function ReplayBanner({ asOf }) {
  if (!asOf) return null;
  return (
    <p
      role="status"
      className="mb-4 rounded-md border border-indigo-200 bg-indigo-50 px-4 py-2 text-sm text-indigo-900"
    >
      History replay: figures as they stood at <strong>{formatDateTime(asOf)}</strong>.
    </p>
  );
}
