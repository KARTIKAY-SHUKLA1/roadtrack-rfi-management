// The RoadTrack mark: the six road layers as stacked bars (BC on top), the
// upper ones shorter, as in a cross-section. Decorative: the wordmark (or the
// surrounding link) carries the accessible name.
const BARS = [
  { y: 2, w: 12, fill: '#0f172a' }, // BC
  { y: 6, w: 15, fill: '#334155' }, // DBM
  { y: 10, w: 18, fill: '#64748b' }, // WMM
  { y: 14, w: 21, fill: '#0369a1' }, // GSB
  { y: 18, w: 24, fill: '#0284c7' }, // Subgrade
  { y: 22, w: 27, fill: '#d97706' }, // Embankment
];

export function LogoMark({ className = 'h-7 w-7', inverted = false }) {
  return (
    <svg viewBox="0 0 28 28" className={className} aria-hidden="true" focusable="false">
      {BARS.map((b, i) => (
        <rect
          key={b.y}
          x={(28 - b.w) / 2}
          y={b.y}
          width={b.w}
          height="3"
          rx="1"
          fill={inverted && i < 3 ? ['#f8fafc', '#e2e8f0', '#cbd5e1'][i] : b.fill}
        />
      ))}
    </svg>
  );
}

/** Mark + wordmark. */
export function Logo({ inverted = false, className = '' }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <LogoMark inverted={inverted} />
      <span
        className={`text-lg font-semibold tracking-tight ${inverted ? 'text-white' : 'text-slate-900'}`}
      >
        Road<span className={inverted ? 'text-sky-300' : 'text-sky-700'}>Track</span>
      </span>
    </span>
  );
}
