// One page of audit entries, readable: who (name, role), what, when (IST),
// the old → new values field by field, the reason and the request id.
import { Link } from 'react-router';
import { Button } from '../../components/Button.jsx';
import { EmptyState, ErrorAlert, Loading } from '../../components/Feedback.jsx';
import { ROLE_LABEL, formatDateTime } from '../../lib/format.js';

const ACTION_LABEL = {
  create: 'Created',
  edit: 'Edited',
  submit: 'Submitted',
  schedule: 'Inspection scheduled',
  inspect: 'Inspection recorded',
  approve: 'Approved',
  reject: 'Rejected',
  partApprove: 'Part approved',
  'partial-approve': 'Part approved',
  revise: 'Revision created',
  revoke: 'Approval revoked',
  raise: 'Risk flag raised',
  clear: 'Cleared',
  resolve: 'Resolved by revocation',
  supersede: 'Superseded',
  resolveFlagByRevoke: 'Flagged approval revoked',
  upload: 'Plan uploaded',
  set: 'Set',
  'auth.login': 'Signed in',
  'auth.logout': 'Signed out',
  'admin.create': 'Created by admin',
  'admin.update': 'Updated by admin',
  'admin.engineers': 'Engineers assigned',
  'admin.reorder': 'Layer order changed',
  'seed.create': 'Sample data',
};

export const actionLabel = (action) => ACTION_LABEL[action] ?? action;

const ENTITY_LABEL = {
  rfi: 'RFI',
  risk_flag: 'Risk flag',
  plan: 'Plan',
  user: 'User',
  company: 'Company',
  project: 'Project',
  package: 'Package',
  package_engineer: 'Engineer assignment',
  layer: 'Layer',
  dev_clock: 'Dev clock',
};

/** A value as short readable text (ranges as chainage-free metres, objects compact). */
function show(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.start === 'number' &&
    typeof value.end === 'number' &&
    Object.keys(value).length === 2
  ) {
    return `${value.start.toLocaleString('en-IN')}–${value.end.toLocaleString('en-IN')} m`;
  }
  return JSON.stringify(value);
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Field-by-field "old → new" rows; fields that did not change are shown once. */
export function Changes({ oldValue, newValue }) {
  if (!isPlainObject(oldValue) && !isPlainObject(newValue)) {
    if ((oldValue ?? null) === null && (newValue ?? null) === null) return null;
    return (
      <p className="text-xs text-slate-700">
        {show(oldValue)} → {show(newValue)}
      </p>
    );
  }
  const before = isPlainObject(oldValue) ? oldValue : {};
  const after = isPlainObject(newValue) ? newValue : {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  if (keys.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
      {keys.map((key) => {
        const had = key in before;
        const has = key in after;
        const same = had && has && JSON.stringify(before[key]) === JSON.stringify(after[key]);
        return (
          <div key={key} className="contents">
            <dt className="font-mono text-slate-500">{key}</dt>
            <dd className="break-all text-slate-800">
              {same || !had ? (
                show(after[key])
              ) : !has ? (
                <span className="text-slate-500 line-through">{show(before[key])}</span>
              ) : (
                <>
                  <span className="text-slate-500">{show(before[key])}</span>
                  <span aria-label="changed to" className="mx-1 text-slate-500">
                    →
                  </span>
                  <span className="font-medium">{show(after[key])}</span>
                </>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function EntityLink({ entry }) {
  const label = ENTITY_LABEL[entry.entityType] ?? entry.entityType;
  const id = String(entry.entityId);
  const text = `${label} ${id.length > 13 ? `${id.slice(0, 8)}…` : id}`;
  if (entry.entityType === 'rfi') {
    return (
      <Link
        to={`/rfis/${id}`}
        className="text-sky-800 underline underline-offset-2 hover:decoration-2"
        title={id}
      >
        {text}
      </Link>
    );
  }
  return <span title={id}>{text}</span>;
}

/**
 * The entries of an infinite audit query, with "Load more".
 * @param {{ query: object, showEntity?: boolean, emptyText?: string }} props
 */
export function AuditEntries({ query, showEntity = false, emptyText = 'No audit entries.' }) {
  if (query.isPending) return <Loading label="Loading history…" />;
  if (query.isError) return <ErrorAlert error={query.error} title="Could not load the history" />;
  const entries = query.data.pages.flatMap((p) => p.entries);
  if (entries.length === 0) return <EmptyState title={emptyText} />;
  return (
    <div className="space-y-3">
      <ol className="divide-y divide-slate-100" aria-label="Audit entries">
        {entries.map((e) => (
          <li key={e.id} className="py-3 first:pt-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <p className="text-sm">
                <span className="font-semibold text-slate-900">{actionLabel(e.action)}</span>
                {showEntity && (
                  <>
                    {' · '}
                    <EntityLink entry={e} />
                  </>
                )}
                <span className="text-slate-600">
                  {' by '}
                  {e.actor ? (
                    <>
                      {e.actor.name}
                      {e.actor.role && (
                        <span className="text-slate-500">
                          {' '}
                          ({ROLE_LABEL[e.actor.role] ?? e.actor.role})
                        </span>
                      )}
                    </>
                  ) : (
                    'the system'
                  )}
                </span>
              </p>
              <time dateTime={e.at} className="text-xs text-slate-500">
                {formatDateTime(e.at, { seconds: true })}
              </time>
            </div>
            <div className="mt-1.5 space-y-1">
              <Changes oldValue={e.oldValue} newValue={e.newValue} />
              {e.reason && (
                <p className="text-xs text-slate-700">
                  <span className="text-slate-500">Reason: </span>
                  {e.reason}
                </p>
              )}
              {e.requestId && (
                <p className="font-mono text-[11px] text-slate-500">request {e.requestId}</p>
              )}
            </div>
          </li>
        ))}
      </ol>
      {query.hasNextPage && (
        <Button
          variant="secondary"
          onClick={() => query.fetchNextPage()}
          busy={query.isFetchingNextPage}
        >
          {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </Button>
      )}
      {query.isFetchNextPageError && <ErrorAlert error={query.error} />}
    </div>
  );
}
