const BASE =
  'inline-flex items-center justify-center gap-2 rounded-md px-3.5 py-2 text-sm font-medium ' +
  'transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ' +
  'disabled:cursor-not-allowed disabled:opacity-50';

const VARIANTS = {
  primary: 'bg-slate-900 text-white hover:bg-slate-700 focus-visible:outline-slate-900',
  secondary:
    'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 focus-visible:outline-slate-500',
  danger: 'bg-rose-700 text-white hover:bg-rose-600 focus-visible:outline-rose-700',
  success: 'bg-emerald-700 text-white hover:bg-emerald-600 focus-visible:outline-emerald-700',
  ghost: 'text-slate-700 hover:bg-slate-100 focus-visible:outline-slate-500',
};

export const buttonClass = (variant = 'primary', extra = '') =>
  `${BASE} ${VARIANTS[variant] ?? VARIANTS.primary} ${extra}`.trim();

/** A button; type defaults to "button" so it never submits a form by accident. */
export function Button({
  variant = 'primary',
  className = '',
  type = 'button',
  busy = false,
  disabled = false,
  ...props
}) {
  return (
    <button
      type={type}
      className={buttonClass(variant, className)}
      aria-busy={busy || undefined}
      disabled={disabled || busy}
      {...props}
    />
  );
}
