import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Card, ErrorAlert, Loading, SuccessNote } from '../../components/Feedback.jsx';
import { RiskBadge, StatusBadge } from '../../components/StatusBadge.jsx';
import { Button } from '../../components/Button.jsx';
import { ORIGIN_LABEL, formatDateTime, formatLength } from '../../lib/format.js';
import { useRfi } from './api.js';
import { ActionPanel } from './ActionPanel.jsx';
import { useAuth } from '../auth/AuthContext.jsx';
import { flagActionsFor } from '../flags/api.js';
import { FlagActionButtons, FlagActionForm } from '../flags/FlagActions.jsx';
import { useAudit } from '../audit/api.js';
import { AuditEntries } from '../audit/AuditEntries.jsx';

function Fact({ label, children }) {
  return (
    <div className="py-2 sm:grid sm:grid-cols-3 sm:gap-4">
      <dt className="text-sm text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-900 sm:col-span-2 sm:mt-0">{children}</dd>
    </div>
  );
}

const who = (person, at) =>
  person || at ? `${person?.name ?? '—'}${at ? `, ${formatDateTime(at)}` : ''}` : '—';

function Facts({ rfi }) {
  return (
    <Card title="Details" id="details">
      <dl className="divide-y divide-slate-100">
        <Fact label="Origin">
          {ORIGIN_LABEL[rfi.origin] ?? rfi.origin}
          {rfi.parentId && (
            <>
              {' · '}
              <Link to={`/rfis/${rfi.parentId}`} className="text-sky-700 underline">
                parent RFI
              </Link>
            </>
          )}
        </Fact>
        <Fact label="Description">
          {rfi.description ? (
            <span className="whitespace-pre-wrap">{rfi.description}</span>
          ) : (
            <span className="text-slate-500">None</span>
          )}
        </Fact>
        <Fact label="Raised">{who(rfi.createdBy, rfi.createdAt)}</Fact>
        <Fact label="Submitted">{formatDateTime(rfi.submittedAt)}</Fact>
        <Fact label="Inspection scheduled for">
          {rfi.scheduledFor ? (
            <>
              {formatDateTime(rfi.scheduledFor)}
              {rfi.scheduledBy && ` (by ${rfi.scheduledBy.name})`}
            </>
          ) : (
            '—'
          )}
        </Fact>
        <Fact label="Inspected">{who(rfi.inspectedBy, rfi.inspectedAt)}</Fact>
        {rfi.inspectionNotes && (
          <Fact label="Inspection notes">
            <span className="whitespace-pre-wrap">{rfi.inspectionNotes}</span>
          </Fact>
        )}
        <Fact label="Decided">{who(rfi.decidedBy, rfi.decidedAt)}</Fact>
        {rfi.decisionReason && (
          <Fact label="Decision reason">
            <span className="whitespace-pre-wrap">{rfi.decisionReason}</span>
          </Fact>
        )}
        {rfi.approval && (
          <Fact label="Approved range">
            <span className="font-mono text-xs">
              {rfi.approval.chainage.from} – {rfi.approval.chainage.to}
            </span>{' '}
            ({formatLength(rfi.approval.range.end - rfi.approval.range.start)}),{' '}
            {who(rfi.approval.approvedBy, rfi.approval.approvedAt)}
          </Fact>
        )}
      </dl>
    </Card>
  );
}

function Revisions({ rfi }) {
  return (
    <Card title="Revisions" id="revisions">
      {rfi.revisions.length <= 1 ? (
        <p className="text-sm text-slate-500">This RFI has no other revisions.</p>
      ) : (
        <ol className="space-y-2">
          {rfi.revisions.map((r) => {
            const current = r.id === rfi.id;
            return (
              <li
                key={r.id}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-1.5 ${current ? 'bg-sky-50 ring-1 ring-sky-200' : ''}`}
              >
                <div className="min-w-0">
                  {current ? (
                    <span className="font-mono text-xs font-semibold" aria-current="page">
                      {r.number}
                    </span>
                  ) : (
                    <Link
                      to={`/rfis/${r.id}`}
                      className="font-mono text-xs text-sky-800 underline underline-offset-2 hover:decoration-2"
                    >
                      {r.number}
                    </Link>
                  )}
                  <p className="text-xs text-slate-600">
                    {r.chainage.from} – {r.chainage.to} · {ORIGIN_LABEL[r.origin] ?? r.origin}
                  </p>
                </div>
                <StatusBadge status={r.status} />
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

function Timeline({ rfi }) {
  return (
    <Card title="Status history" id="timeline">
      {rfi.timeline.length === 0 ? (
        <p className="text-sm text-slate-500">No status changes yet.</p>
      ) : (
        <ol className="relative space-y-4 border-l border-slate-200 pl-5">
          {rfi.timeline.map((t, i) => (
            <li key={i} className="relative">
              <span
                aria-hidden="true"
                className="absolute -left-[25px] top-1 h-2.5 w-2.5 rounded-full bg-slate-400 ring-4 ring-white"
              />
              <div className="flex flex-wrap items-center gap-1.5 text-sm">
                {t.fromStatus ? (
                  <>
                    <StatusBadge status={t.fromStatus} />
                    <span aria-label="to" className="text-slate-500">
                      →
                    </span>
                  </>
                ) : null}
                <StatusBadge status={t.toStatus} />
              </div>
              <p className="mt-1 text-xs text-slate-500">
                {formatDateTime(t.at)}
                {t.by && ` · ${t.by.name}`}
              </p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function Flags({ rfi }) {
  const { user } = useAuth();
  const [active, setActive] = useState(null); // { id, action }
  const [done, setDone] = useState(null);
  const open = rfi.flags.filter((f) => f.open).length;
  return (
    <Card
      title="Risk flags"
      id="flags"
      actions={
        open > 0 && (
          <span className="rounded-full bg-orange-700 px-2 py-0.5 text-xs font-medium text-white">
            {open} open
          </span>
        )
      }
    >
      <SuccessNote className="mb-3">{done}</SuccessNote>
      {rfi.flags.length === 0 ? (
        <p className="text-sm text-slate-500">No risk flags on this RFI.</p>
      ) : (
        <ul className="space-y-3">
          {rfi.flags.map((f) => {
            const isActive = active?.id === f.id;
            return (
              <li
                key={f.id}
                className={`rounded-md border px-3 py-2 text-sm ${f.open ? 'border-orange-300 bg-orange-50' : 'border-slate-200'}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs">
                    {f.chainage.from} – {f.chainage.to}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <FlagActionButtons
                      flag={f}
                      allowed={flagActionsFor(user, f)}
                      open={isActive ? active.action : null}
                      onOpen={(action) => {
                        setDone(null);
                        setActive(action ? { id: f.id, action } : null);
                      }}
                    />
                    <RiskBadge open={f.open} />
                  </div>
                </div>
                <p className="mt-1 text-slate-700">
                  <span className="font-medium text-red-900">
                    {f.cause.layer} below was revoked
                  </span>
                  {f.cause.labTestRef && ` (lab test ${f.cause.labTestRef})`}: {f.cause.reason}
                </p>
                <p className="mt-0.5 text-xs text-slate-600">
                  Raised {formatDateTime(f.raisedAt)}
                  {f.resolvedAt &&
                    ` · ${f.resolution?.toLowerCase() ?? 'resolved'} ${formatDateTime(f.resolvedAt)}${f.resolvedBy ? ` by ${f.resolvedBy.name}` : ''}`}
                </p>
                {f.resolutionNote && <p className="mt-0.5 text-xs">{f.resolutionNote}</p>}
                {isActive && (
                  <div className="mt-3">
                    <FlagActionForm
                      key={active.action}
                      flag={f}
                      action={active.action}
                      onClose={() => setActive(null)}
                      onDone={(message) => {
                        setActive(null);
                        setDone(message);
                      }}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function History({ rfi }) {
  const query = useAudit({ entityType: 'rfi', entityId: rfi.id, limit: 20 });
  return (
    <Card title="History (audit trail)" id="history">
      <AuditEntries query={query} emptyText="No audit entries for this RFI yet." />
    </Card>
  );
}

export function RfiDetailPage() {
  const { id } = useParams();
  const query = useRfi(id);

  if (query.isPending) return <Loading label="Loading RFI…" />;
  if (query.isError) {
    return (
      <div className="space-y-4">
        <ErrorAlert error={query.error} title="Could not load the RFI" />
        <div className="flex gap-3">
          <Button variant="secondary" onClick={() => query.refetch()}>
            Try again
          </Button>
          <Link to="/rfis" className="self-center text-sm text-sky-700 underline">
            Back to RFIs
          </Link>
        </div>
      </div>
    );
  }
  const rfi = query.data;

  return (
    <article aria-labelledby="rfi-heading">
      <nav aria-label="Breadcrumb" className="mb-3 text-sm">
        <Link to="/rfis" className="text-sky-700 underline underline-offset-2 hover:decoration-2">
          RFIs
        </Link>
        <span aria-hidden="true" className="mx-2 text-slate-500">
          /
        </span>
        <span className="text-slate-500">{rfi.number}</span>
      </nav>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 id="rfi-heading" className="font-mono text-xl font-semibold text-slate-900">
              {rfi.number}
            </h1>
            <StatusBadge status={rfi.status} />
            {query.isFetching && (
              <span className="text-xs text-slate-500" aria-live="polite">
                Refreshing…
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-slate-600">
            {rfi.packageCode} · {rfi.layer.name} ·{' '}
            <span className="font-mono">
              {rfi.chainage.from} – {rfi.chainage.to}
            </span>{' '}
            · {formatLength(rfi.lengthM)}
          </p>
        </div>
        <p className="text-xs text-slate-500">
          Version {rfi.version} · updated {formatDateTime(rfi.updatedAt)}
        </p>
      </header>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <ActionPanel key={rfi.id} rfi={rfi} />
          <Facts rfi={rfi} />
          <Flags rfi={rfi} />
          <History rfi={rfi} />
        </div>
        <div className="space-y-6">
          <Revisions rfi={rfi} />
          <Timeline rfi={rfi} />
        </div>
      </div>
    </article>
  );
}
