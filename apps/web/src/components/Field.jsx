import { useId } from 'react';

const CONTROL =
  'block w-full rounded-md border bg-white px-3 py-2 text-sm text-slate-900 shadow-xs ' +
  'placeholder:text-slate-500 focus:outline-2 focus:outline-offset-0 focus:outline-sky-600 ' +
  'disabled:bg-slate-100 disabled:text-slate-500';

const border = (error) => (error ? 'border-rose-500' : 'border-slate-300');

/**
 * Label + control + hint + error, wired for screen readers
 * (aria-describedby, aria-invalid). `render` receives the control props.
 */
function FieldShell({ label, hint, error, required, className = '', render }) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">
        {label}
        {required && (
          <span className="text-rose-700" aria-hidden="true">
            {' *'}
          </span>
        )}
      </label>
      {render({
        id,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
        required,
      })}
      {hint && (
        <p id={hintId} className="mt-1 text-xs text-slate-500">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="mt-1 text-xs font-medium text-rose-700">
          {error}
        </p>
      )}
    </div>
  );
}

export function TextField({
  label,
  hint,
  error,
  required,
  className,
  inputClassName = '',
  ...props
}) {
  return (
    <FieldShell
      label={label}
      hint={hint}
      error={error}
      required={required}
      className={className}
      render={(control) => (
        <input
          type="text"
          className={`${CONTROL} ${border(error)} ${inputClassName}`}
          {...control}
          {...props}
        />
      )}
    />
  );
}

export function TextAreaField({ label, hint, error, required, className, rows = 3, ...props }) {
  return (
    <FieldShell
      label={label}
      hint={hint}
      error={error}
      required={required}
      className={className}
      render={(control) => (
        <textarea rows={rows} className={`${CONTROL} ${border(error)}`} {...control} {...props} />
      )}
    />
  );
}

export function SelectField({ label, hint, error, required, className, children, ...props }) {
  return (
    <FieldShell
      label={label}
      hint={hint}
      error={error}
      required={required}
      className={className}
      render={(control) => (
        <select className={`${CONTROL} ${border(error)}`} {...control} {...props}>
          {children}
        </select>
      )}
    />
  );
}

export function CheckboxField({ label, hint, className = '', ...props }) {
  const id = useId();
  return (
    <div className={`flex items-start gap-2 ${className}`}>
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:outline-2 focus:outline-sky-600"
        {...props}
      />
      <label htmlFor={id} className="text-sm text-slate-700">
        {label}
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </label>
    </div>
  );
}
