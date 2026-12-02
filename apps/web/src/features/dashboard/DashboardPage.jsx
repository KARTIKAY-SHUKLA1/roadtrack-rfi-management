// /dashboard: one package at a glance, as of now or any past date (history
// replay). Km done is the CERTIFIED figure: approved stretches that are at
// risk (Variant B: the layer below was revoked) are shown in orange and do
// not count until their flag is cleared.
import { Link } from 'react-router';
import { ROLES } from '@roadtrack/shared';
import { Card, EmptyState, ErrorAlert, Loading, PageHeader } from '../../components/Feedback.jsx';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import {
  AsOfPicker,
  PackageSelect,
  ReplayBanner,
  useReportParams,
} from '../../components/ReportControls.jsx';
import { dateToAsOf } from '../../lib/asOf.js';
import { formatDate, formatDateTime, formatKm } from '../../lib/format.js';
import { toQueryString } from '../../lib/query.js';
import { STRIP_STYLE } from '../../lib/statusColors.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { usePlannedVsActual, useProgress, useStuck } from '../reports/api.js';
import {
  ChartLegend,
  DaysBehindBadge,
  LayerChart,
  PlannedVsActualTable,
  niceMax,
} from './PlannedVsActualChart.jsx';
import { PlanUploadPanel } from './PlanUploadPanel.jsx';

const pct = (km, total) => `${Math.max(0, Math.min(100, (km / total) * 100))}%`;

function KmCard({ layer, totalKm }) {
  const atRisk = layer.atRiskKm > 0;
  return (
    <li
      className={`rounded-lg border bg-white p-4 shadow-xs ${atRisk ? 'border-orange-300' : 'border-slate-200'}`}
      data-testid={`km-card-${layer.layer}`}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">{layer.name}</h3>
        {atRisk && (
          <span className="rounded-full bg-orange-700 px-2 py-0.5 text-xs font-medium text-white">
            ⚠ At risk
          </span>
        )}
      </div>
      <p className="mt-2">
        <span className="text-3xl font-semibold tabular-nums tracking-tight text-slate-900">
          {formatKm(layer.certifiedKm)}
        </span>
        <span className="ml-1.5 text-sm text-slate-500">
          done (certified) of {formatKm(totalKm)}
        </span>
      </p>
      <div
        className="mt-3 flex h-2.5 w-full gap-px overflow-hidden rounded-full bg-slate-100"
        role="img"
        aria-label={`${layer.name}: ${formatKm(layer.certifiedKm)} certified, ${formatKm(layer.atRiskKm)} at risk, of ${formatKm(totalKm)}`}
      >
        <div className="h-full bg-green-600" style={{ width: pct(layer.certifiedKm, totalKm) }} />
        <div
          className={`h-full ${STRIP_STYLE.AT_RISK.swatch}`}
          style={{ width: pct(layer.atRiskKm, totalKm) }}
        />
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
        <div>
          <dt className="text-slate-500">Approved</dt>
          <dd className="font-medium tabular-nums text-slate-900">{formatKm(layer.approvedKm)}</dd>
        </div>
        <div>
          <dt className={atRisk ? 'font-medium text-orange-800' : 'text-slate-500'}>At risk</dt>
          <dd
            className={`tabular-nums ${atRisk ? 'font-semibold text-orange-800' : 'font-medium text-slate-900'}`}
          >
            {formatKm(layer.atRiskKm)}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Not approved</dt>
          <dd className="font-medium tabular-nums text-slate-900">
            {formatKm(Math.max(0, Math.round((totalKm - layer.approvedKm) * 1000) / 1000))}
          </dd>
        </div>
      </dl>
    </li>
  );
}

function KmSection({ progress, totalKm, packageId }) {
  const layers = progress.layers;
  const atRiskKm = layers.reduce((sum, l) => sum + l.atRiskKm, 0);
  const atRiskLayers = layers.filter((l) => l.atRiskKm > 0);
  return (
    <section aria-labelledby="km-heading" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 id="km-heading" className="text-lg font-semibold text-slate-900">
          Km done by layer
        </h2>
        <p className="text-xs text-slate-500">
          Km done = certified = approved minus at risk · bottom layer first
        </p>
      </div>
      {atRiskKm > 0 && (
        <div
          role="note"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-orange-300 bg-orange-50 px-4 py-3 text-sm text-orange-950"
        >
          <p>
            <strong>{formatKm(Math.round(atRiskKm * 1000) / 1000)} approved but at risk</strong> on{' '}
            {atRiskLayers.map((l) => l.name).join(', ')}: a lower layer was revoked after a failed
            lab test. These stretches do not count as km done until their flags are cleared.
          </p>
          <Link
            to={`/risk-flags${toQueryString({ packageId })}`}
            className="font-medium text-orange-900 underline"
          >
            Review risk flags
          </Link>
        </div>
      )}
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {layers.map((l) => (
          <KmCard key={l.layerId} layer={l} totalKm={totalKm} />
        ))}
      </ul>
    </section>
  );
}

function PlannedVsActualSection({ pva, nameOf }) {
  const yMax = niceMax(
    Math.max(
      0,
      ...pva.layers.flatMap((l) =>
        l.months.flatMap((m) => [m.plannedCumulativeKm, m.actualCumulativeKm ?? 0]),
      ),
    ),
  );
  return (
    <Card
      title="Planned vs actual"
      id="pva"
      actions={
        <span className="text-xs text-slate-500">
          {pva.plan ? `Plan version ${pva.plan.version}` : 'No plan uploaded'}
        </span>
      }
    >
      <div className="space-y-4">
        <ChartLegend />
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {pva.layers.map((l) => (
            <li key={l.layerId} className="rounded-md border border-slate-100 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">{nameOf(l)}</h3>
                <DaysBehindBadge layer={l} />
              </div>
              <LayerChart layer={l} name={nameOf(l)} yMax={yMax} currentMonth={pva.currentMonth} />
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {l.plannedKmToDate === null
                  ? `Actual ${formatKm(l.actualKm)}`
                  : `Planned to date ${formatKm(l.plannedKmToDate)} · actual ${formatKm(l.actualKm)}`}
              </p>
            </li>
          ))}
        </ul>
        <details>
          <summary className="cursor-pointer text-sm text-sky-800">Show as a table</summary>
          <div className="mt-2">
            <PlannedVsActualTable layers={pva.layers} nameOf={nameOf} />
          </div>
        </details>
      </div>
    </Card>
  );
}

const TH = 'px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500';
const TD = 'px-3 py-2';

function StuckSection({ stuck, packageId, layerIdOf, nameOf }) {
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <Card title={`Stuck stretches (${stuck.stuckStretches.length})`} id="stuck">
        <p className="mb-3 text-xs text-slate-500">
          Approved on one layer, but the next layer has not started on it.
        </p>
        {stuck.stuckStretches.length === 0 ? (
          <EmptyState title="Nothing is stuck" />
        ) : (
          <div className="relative overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <caption className="sr-only">Stuck stretches</caption>
              <thead>
                <tr>
                  <th scope="col" className={TH}>
                    Layer → next
                  </th>
                  <th scope="col" className={TH}>
                    Stretch
                  </th>
                  <th scope="col" className={`${TH} text-right`}>
                    Length
                  </th>
                  <th scope="col" className={`${TH} text-right`}>
                    Waiting
                  </th>
                  <th scope="col" className={TH}>
                    <span className="sr-only">RFIs</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stuck.stuckStretches.map((s) => (
                  <tr key={`${s.layer}-${s.range.start}`}>
                    <td className={TD}>
                      {nameOf(s.layer)} <span className="text-slate-500">→</span>{' '}
                      {nameOf(s.nextLayer)}
                    </td>
                    <td className={`${TD} whitespace-nowrap font-mono text-xs`}>
                      {s.from} – {s.to}
                    </td>
                    <td className={`${TD} text-right tabular-nums`}>{formatKm(s.lengthKm)}</td>
                    <td className={`${TD} whitespace-nowrap text-right tabular-nums`}>
                      {s.daysSinceApproval} d
                      <span className="block text-xs text-slate-500">
                        since {formatDate(s.approvedAt)}
                      </span>
                    </td>
                    <td className={TD}>
                      <Link
                        className="whitespace-nowrap text-sky-800 underline underline-offset-2 hover:decoration-2"
                        to={`/rfis${toQueryString({ packageId, layerId: layerIdOf(s.layer), from: s.from, to: s.to })}`}
                      >
                        View RFIs
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card
        title={`Waiting over 48 h for inspection (${stuck.waitingForInspection.length})`}
        id="waiting"
      >
        <p className="mb-3 text-xs text-slate-500">
          Submitted or scheduled RFIs not inspected within 48 hours of submission.
        </p>
        {stuck.waitingForInspection.length === 0 ? (
          <EmptyState title="No RFI has waited over 48 hours" />
        ) : (
          <div className="relative overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <caption className="sr-only">RFIs waiting over 48 hours for inspection</caption>
              <thead>
                <tr>
                  <th scope="col" className={TH}>
                    RFI
                  </th>
                  <th scope="col" className={TH}>
                    Status
                  </th>
                  <th scope="col" className={TH}>
                    Stretch
                  </th>
                  <th scope="col" className={`${TH} text-right`}>
                    Waiting
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stuck.waitingForInspection.map((w) => (
                  <tr key={w.rfiId}>
                    <td className={`${TD} whitespace-nowrap`}>
                      <Link
                        to={`/rfis/${w.rfiId}`}
                        className="font-mono text-xs font-medium text-sky-800 underline underline-offset-2 hover:decoration-2"
                      >
                        {w.number}
                      </Link>
                    </td>
                    <td className={TD}>
                      <StatusBadge status={w.status} />
                    </td>
                    <td className={`${TD} whitespace-nowrap font-mono text-xs`}>
                      {w.from} – {w.to}
                    </td>
                    <td className={`${TD} whitespace-nowrap text-right tabular-nums`}>
                      <span className="font-semibold text-rose-800">
                        {Math.floor(w.hoursWaiting)} h
                      </span>
                      <span className="block text-xs text-slate-500">
                        since {formatDateTime(w.submittedAt)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function Block({ query, label, children }) {
  if (query.isPending) return <Loading label={`Loading ${label}…`} />;
  if (query.isError) return <ErrorAlert error={query.error} title={`Could not load ${label}`} />;
  return children(query.data);
}

export function DashboardPage() {
  const { user } = useAuth();
  const { params, setParam, packages, packageId, pkg } = useReportParams();
  const date = params.get('date') ?? '';
  const asOf = dateToAsOf(date);
  const progress = useProgress(packageId, asOf);
  const pva = usePlannedVsActual(packageId, asOf);
  const stuck = useStuck(packageId, asOf);

  const layers = progress.data?.layers ?? [];
  const nameOf = (l) => {
    const code = typeof l === 'string' ? l : l.layer;
    return layers.find((x) => x.layer === code)?.name ?? code;
  };
  const layerIdOf = (code) => layers.find((x) => x.layer === code)?.layerId;
  const totalKm = pkg ? (pkg.endM - pkg.startM) / 1000 : 20;
  const refreshing = progress.isFetching || pva.isFetching || stuck.isFetching;

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle={
          pkg ? (
            <>
              {pkg.project?.name} · {pkg.code} {pkg.name} · {pkg.contractorCompany?.name}
            </>
          ) : (
            'Package progress, plan and bottlenecks.'
          )
        }
        actions={
          packageId && (
            <Link
              to={`/strip${toQueryString({ packageId })}`}
              className="inline-flex items-center rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500"
            >
              Open strip view
            </Link>
          )
        }
      />
      <div className="mb-6 grid gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-xs sm:grid-cols-2">
        <PackageSelect
          packages={packages}
          value={packageId}
          onChange={(value) => setParam('packageId', value)}
        />
        <AsOfPicker
          type="date"
          value={date}
          asOf={asOf}
          onChange={(value) => setParam('date', value)}
        />
      </div>
      <ErrorAlert error={packages.error} title="Could not load packages" className="mb-4" />
      <ReplayBanner asOf={asOf} />
      {refreshing && !progress.isPending && (
        <p className="sr-only" aria-live="polite">
          Refreshing…
        </p>
      )}
      {packages.isSuccess && packages.data.length === 0 ? (
        <EmptyState title="No packages">You are not assigned to any package yet.</EmptyState>
      ) : !packageId ? (
        <Loading label="Loading packages…" />
      ) : (
        <div className="space-y-8">
          <Block query={progress} label="progress">
            {(data) => <KmSection progress={data} totalKm={totalKm} packageId={packageId} />}
          </Block>
          <Block query={pva} label="planned vs actual">
            {(data) => <PlannedVsActualSection pva={data} nameOf={nameOf} />}
          </Block>
          <section aria-labelledby="bottlenecks-heading" className="space-y-3">
            <h2 id="bottlenecks-heading" className="text-lg font-semibold text-slate-900">
              Bottlenecks
            </h2>
            <Block query={stuck} label="bottlenecks">
              {(data) => (
                <StuckSection
                  stuck={data}
                  packageId={packageId}
                  layerIdOf={layerIdOf}
                  nameOf={nameOf}
                />
              )}
            </Block>
          </section>
          {user?.role === ROLES.PROJECT_MANAGER && (
            <PlanUploadPanel
              packageId={packageId}
              layers={layers.map((l) => ({ code: l.layer, name: l.name }))}
            />
          )}
        </div>
      )}
    </>
  );
}
