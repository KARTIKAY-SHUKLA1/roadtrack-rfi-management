import { describeError } from '../lib/errors.js';

/** A server or network error, shown verbatim with any validation issues. */
export function ErrorAlert({ error, title, className = '' }) {
  if (!error) return null;
  const { message, issues } = describeError(error);
  return (
    <div
      role="alert"
      className={`rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900 ${className}`}
    >
      {title && <p className="font-semibold">{title}</p>}
      <p>{message}</p>
      {issues.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5">
          {issues.map((issue, i) => (
            <li key={i}>
              {issue.path && <span className="font-mono text-xs">{issue.path}: </span>}
              {issue.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A short success confirmation, announced politely. */
export function SuccessNote({ children, className = '' }) {
  if (!children) return null;
  return (
    <p
      role="status"
      className={`rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-900 ${className}`}
    >
      {children}
    </p>
  );
}

export function Loading({ label = 'Loading…', className = '' }) {
  return (
    <div className={`flex items-center gap-3 py-8 text-sm text-slate-500 ${className}`}>
      <span
        aria-hidden="true"
        className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-slate-700"
      />
      <span aria-live="polite">{label}</span>
    </div>
  );
}

export function EmptyState({ title, children }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
      <p className="text-sm font-medium text-slate-800">{title}</p>
      {children && <div className="mt-1 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {subtitle && <div className="mt-1 text-sm text-slate-500">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

const HEADINGS = { 2: 'h2', 3: 'h3' };

export function Card({ title, children, className = '', headingLevel = 2, actions, id }) {
  const Heading = HEADINGS[headingLevel] ?? 'h2';
  const headingId = id ? `${id}-heading` : undefined;
  return (
    <section
      aria-labelledby={headingId}
      className={`rounded-lg border border-slate-200 bg-white shadow-xs ${className}`}
    >
      {title && (
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <Heading id={headingId} className="text-sm font-semibold text-slate-900">
            {title}
          </Heading>
          {actions}
        </div>
      )}
      <div className="px-4 py-4">{children}</div>
    </section>
  );
}
