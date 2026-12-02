// /risk-flags: every risk flag the user may see (Variant B). A flag means an
// approved stretch whose lower layer was revoked: it stays approved but is
// no longer counted as km done until the flag is cleared or the approval is
// revoked too.
import { Fragment, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { SelectField } from '../../components/Field.jsx';
import {
  EmptyState,
  ErrorAlert,
  Loading,
  PageHeader,
  SuccessNote,
} from '../../components/Feedback.jsx';
import { RiskBadge, StatusBadge } from '../../components/StatusBadge.jsx';
import { formatDateTime } from '../../lib/format.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { usePackages } from '../rfis/api.js';
import { flagActionsFor, useRiskFlags } from './api.js';
import { FlagActionButtons, FlagActionForm } from './FlagActions.jsx';

const RESOLUTION_LABEL = {
  CLEARED: 'Cleared',
  REVOKED: 'Revoked',
  SUPERSEDED: 'Superseded',
};

export function FlagStatus({ flag }) {
  if (flag.open) return <RiskBadge open />;
  return (
    <div className="space-y-0.5">
      <RiskBadge open={false} />
      <p className="text-xs text-slate-600">
        {RESOLUTION_LABEL[flag.resolution] ?? flag.resolution} {formatDateTime(flag.resolvedAt)}
        {flag.resolvedBy && ` by ${flag.resolvedBy.name}`}
      </p>
      {flag.resolutionNote && <p className="text-xs text-slate-500">“{flag.resolutionNote}”</p>}
    </div>
  );
}

export function RiskFlagsPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const packageId = params.get('packageId') ?? '';
  const open = params.has('open') ? (params.get('open') ?? '') : 'true';
  const packages = usePackages();
  const flags = useRiskFlags({ packageId, open });
  const [active, setActive] = useState(null); // { id, action }
  const [done, setDone] = useState(null);

  const setFilter = (key) => (e) => {
    const next = new URLSearchParams(params);
    next.set(key, e.target.value);
    if (key === 'packageId' && e.target.value === '') next.delete(key);
    setParams(next);
    setActive(null);
  };

  return (
    <>
      <PageHeader
        title="Risk flags"
        subtitle={
          <>
            Approved stretches whose lower layer was revoked after a failed lab test. They stay
            approved but are <span className="font-medium text-orange-800">at risk</span> and do not
            count as km done until cleared or revoked.
          </>
        }
      />
      <form
        aria-label="Filter risk flags"
        onSubmit={(e) => e.preventDefault()}
        className="mb-6 grid gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-xs sm:grid-cols-3"
      >
        <SelectField label="Package" value={packageId} onChange={setFilter('packageId')}>
          <option value="">All packages</option>
          {(packages.data ?? []).map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.code} · {p.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="Show" value={open} onChange={setFilter('open')}>
          <option value="true">Open flags</option>
          <option value="false">Resolved flags</option>
          <option value="">All flags</option>
        </SelectField>
      </form>
      <SuccessNote className="mb-4">{done}</SuccessNote>
      {flags.isPending ? (
        <Loading label="Loading risk flags…" />
      ) : flags.isError ? (
        <ErrorAlert error={flags.error} title="Could not load risk flags" />
      ) : flags.data.length === 0 ? (
        <EmptyState title={open === 'true' ? 'No open risk flags' : 'No risk flags'}>
          {open === 'true'
            ? 'Nothing is at risk: no approval sits on a revoked lower layer.'
            : 'Try another filter.'}
        </EmptyState>
      ) : (
        <div className="relative overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-xs">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <caption className="sr-only">Risk flags</caption>
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-3">
                  Flagged RFI
                </th>
                <th scope="col" className="px-4 py-3">
                  Layer
                </th>
                <th scope="col" className="px-4 py-3">
                  Stretch
                </th>
                <th scope="col" className="px-4 py-3">
                  Cause
                </th>
                <th scope="col" className="px-4 py-3">
                  Raised
                </th>
                <th scope="col" className="px-4 py-3">
                  Status
                </th>
                <th scope="col" className="px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {flags.data.map((flag) => {
                const allowed = flagActionsFor(user, flag);
                const isActive = active?.id === flag.id;
                return (
                  <Fragment key={flag.id}>
                    <tr className={`align-top ${flag.open ? 'bg-orange-50/40' : ''}`}>
                      <td className="whitespace-nowrap px-4 py-3">
                        <Link
                          to={`/rfis/${flag.rfi.id}`}
                          className="font-mono text-xs font-medium text-sky-800 underline underline-offset-2 hover:decoration-2"
                        >
                          {flag.rfi.number}
                        </Link>
                        <div className="mt-1">
                          <StatusBadge status={flag.rfi.status} />
                        </div>
                      </td>
                      <td className="px-4 py-3">{flag.layer}</td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs">
                        {flag.chainage.from} – {flag.chainage.to}
                      </td>
                      <td className="max-w-xs px-4 py-3">
                        <p>
                          <span className="font-medium text-red-900">
                            {flag.cause.layer} revoked
                          </span>
                          {flag.cause.labTestRef && (
                            <span className="text-slate-600"> · lab {flag.cause.labTestRef}</span>
                          )}
                        </p>
                        {flag.cause.reason && (
                          <p className="mt-0.5 text-xs text-slate-500">{flag.cause.reason}</p>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                        {formatDateTime(flag.raisedAt)}
                      </td>
                      <td className="px-4 py-3">
                        <FlagStatus flag={flag} />
                      </td>
                      <td className="px-4 py-3">
                        <FlagActionButtons
                          flag={flag}
                          allowed={allowed}
                          open={isActive ? active.action : null}
                          onOpen={(action) => {
                            setDone(null);
                            setActive(action ? { id: flag.id, action } : null);
                          }}
                        />
                      </td>
                    </tr>
                    {isActive && (
                      <tr>
                        <td colSpan={7} className="px-4 pb-4">
                          <FlagActionForm
                            key={active.action}
                            flag={flag}
                            action={active.action}
                            onClose={() => setActive(null)}
                            onDone={(message) => {
                              setActive(null);
                              setDone(message);
                            }}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
