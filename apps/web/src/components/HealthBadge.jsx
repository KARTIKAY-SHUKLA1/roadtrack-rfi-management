import { useApiHealth } from '../useApiHealth.js';

const BADGE = {
  checking: { label: 'Checking system status…', className: 'bg-slate-100 text-slate-600' },
  ok: { label: 'All systems operational', className: 'bg-emerald-50 text-emerald-700' },
  degraded: { label: 'Database unavailable', className: 'bg-amber-50 text-amber-800' },
  unreachable: { label: 'API unreachable', className: 'bg-rose-50 text-rose-700' },
};

/** Live API health (GET /api/v1/health), read once on load. */
export function HealthBadge() {
  const health = useApiHealth();
  const badge = BADGE[health.state];
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="System status"
      className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium ${badge.className}`}
    >
      <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current" />
      {badge.label}
      {health.version && <span className="opacity-70">v{health.version}</span>}
    </div>
  );
}

export function Footer() {
  return (
    <footer className="border-t border-slate-200 bg-white">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-slate-500 sm:px-6">
        <span>RoadTrack · RFI workflow and layer-wise progress · all times IST</span>
        <HealthBadge />
      </div>
    </footer>
  );
}
