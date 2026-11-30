import { useApiHealth } from './useApiHealth.js';

const LAYERS = ['BC', 'DBM', 'WMM', 'GSB', 'Subgrade', 'Embankment'];

const BADGE = {
  checking: { label: 'Checking system status…', className: 'bg-slate-100 text-slate-600' },
  ok: { label: 'All systems operational', className: 'bg-emerald-50 text-emerald-700' },
  degraded: { label: 'Database unavailable', className: 'bg-amber-50 text-amber-800' },
  unreachable: { label: 'API unreachable', className: 'bg-rose-50 text-rose-700' },
};

function StatusBadge({ health }) {
  const badge = BADGE[health.state];
  return (
    <div
      role="status"
      aria-live="polite"
      className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium ${badge.className}`}
    >
      <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current" />
      {badge.label}
      {health.version && <span className="text-xs opacity-70">v{health.version}</span>}
    </div>
  );
}

export default function App() {
  const health = useApiHealth();

  return (
    <div className="flex min-h-full flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4 sm:px-6">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">RoadTrack</h1>
            <p className="text-sm text-slate-500">RFI workflow &amp; layer-wise progress</p>
          </div>
          <StatusBadge health={health} />
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-6">
        <section aria-labelledby="layers-heading" className="max-w-md">
          <h2 id="layers-heading" className="text-sm font-medium text-slate-500">
            Pavement layers (top to bottom)
          </h2>
          <ol className="mt-3 overflow-hidden rounded-lg border border-slate-200 bg-white">
            {LAYERS.map((layer) => (
              <li
                key={layer}
                className="border-b border-slate-100 px-4 py-2 text-sm last:border-b-0"
              >
                {layer}
              </li>
            ))}
          </ol>
          <p className="mt-6 text-sm text-slate-500">
            Project foundation is running. RFI workflow, progress dashboard and strip view arrive in
            upcoming milestones.
          </p>
        </section>
      </main>
    </div>
  );
}
