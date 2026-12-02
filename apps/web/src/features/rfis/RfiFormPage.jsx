// Raise a new RFI, or edit a DRAFT (contractor). "Save draft" creates or
// updates the draft; "Save & submit" then submits it. Every rule beyond the
// chainage format is the server's: its refusal is shown verbatim.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { RFI_ACTIONS, formatChainage } from '@roadtrack/shared';
import { Button } from '../../components/Button.jsx';
import { SelectField, TextAreaField, TextField } from '../../components/Field.jsx';
import { ErrorAlert, Loading, PageHeader } from '../../components/Feedback.jsx';
import { formatLength } from '../../lib/format.js';
import { useCreateRfi, useEditRfi, useLayers, usePackages, useRfi, useSubmitRfi } from './api.js';
import { checkRange } from './chainage.js';

function RfiForm({ mode, initial, packages, layers, onSave, saving, error, cancelTo }) {
  const [values, setValues] = useState(initial);
  const [touched, setTouched] = useState({});
  const [attempted, setAttempted] = useState(false);
  const set = (key) => (e) => setValues((v) => ({ ...v, [key]: e.target.value }));
  const touch = (key) => () => setTouched((t) => ({ ...t, [key]: true }));

  const { range, fromError, toError } = checkRange(values.from, values.to);
  const show = (key) => attempted || touched[key];
  const errors = {
    packageId: values.packageId === '' ? 'Choose a package.' : null,
    layerId: values.layerId === '' ? 'Choose a layer.' : null,
    from:
      fromError ?? (values.from.trim() === '' ? 'Enter the start chainage, e.g. 10+000.' : null),
    to: toError ?? (values.to.trim() === '' ? 'Enter the end chainage, e.g. 10+500.' : null),
  };
  const invalid = Object.values(errors).some(Boolean);
  const pkg = packages.find((p) => String(p.id) === values.packageId);

  function save(submit) {
    setAttempted(true);
    if (invalid) return;
    onSave({ ...values, from: values.from.trim(), to: values.to.trim() }, submit);
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save(false);
      }}
      className="max-w-2xl space-y-5 rounded-lg border border-slate-200 bg-white p-6 shadow-xs"
    >
      <ErrorAlert error={error} />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label="Package"
          required
          value={values.packageId}
          onChange={set('packageId')}
          onBlur={touch('packageId')}
          disabled={mode === 'edit'}
          error={show('packageId') ? errors.packageId : null}
          hint={
            pkg ? `Runs ${formatChainage(pkg.startM)} to ${formatChainage(pkg.endM)}` : undefined
          }
        >
          <option value="">Choose a package…</option>
          {packages.map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.code} · {p.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Layer"
          required
          value={values.layerId}
          onChange={set('layerId')}
          onBlur={touch('layerId')}
          disabled={mode === 'edit'}
          error={show('layerId') ? errors.layerId : null}
        >
          <option value="">Choose a layer…</option>
          {layers.map((l) => (
            <option key={l.id} value={String(l.id)}>
              {l.name}
            </option>
          ))}
        </SelectField>
        <TextField
          label="From (km+mmm)"
          required
          placeholder="10+000"
          autoComplete="off"
          inputMode="numeric"
          inputClassName="font-mono"
          value={values.from}
          onChange={set('from')}
          onBlur={touch('from')}
          error={show('from') || fromError ? errors.from : null}
        />
        <TextField
          label="To (km+mmm)"
          required
          placeholder="10+500"
          autoComplete="off"
          inputMode="numeric"
          inputClassName="font-mono"
          value={values.to}
          onChange={set('to')}
          onBlur={touch('to')}
          error={show('to') || toError ? errors.to : null}
        />
      </div>
      <p className="text-sm text-slate-600" aria-live="polite" data-testid="length-preview">
        {range
          ? `Length: ${formatLength(range.end - range.start)} (${formatChainage(range.start)} to ${formatChainage(range.end)})`
          : 'Length: enter both chainages to see the length.'}
      </p>
      <TextAreaField
        label="Description"
        hint="Optional: what was built, references, notes for the engineer."
        maxLength={2000}
        value={values.description}
        onChange={set('description')}
      />
      <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
        <Button type="submit" variant="secondary" busy={saving}>
          {mode === 'edit' ? 'Save changes' : 'Save draft'}
        </Button>
        <Button onClick={() => save(true)} busy={saving}>
          Save &amp; submit
        </Button>
        <Link
          to={cancelTo}
          className="ml-auto self-center text-sm text-slate-600 underline underline-offset-2 hover:decoration-2"
        >
          Cancel
        </Link>
      </div>
    </form>
  );
}

/** Saved but not submitted: say so, link to the draft, and show the server's reason. */
function SubmitFailure({ failure }) {
  if (!failure) return null;
  return (
    <div className="max-w-2xl space-y-2">
      <ErrorAlert
        error={failure.error}
        title={`Draft ${failure.rfi.number} was saved but could not be submitted`}
      />
      <Link
        to={`/rfis/${failure.rfi.id}`}
        className="text-sm font-medium text-sky-700 underline hover:text-sky-900"
      >
        Open draft {failure.rfi.number}
      </Link>
    </div>
  );
}

function useSaveFlow() {
  const navigate = useNavigate();
  const submit = useSubmitRfi();
  const [failure, setFailure] = useState(null);
  async function after(rfi, andSubmit) {
    if (andSubmit) {
      try {
        await submit.mutateAsync(rfi);
      } catch (error) {
        setFailure({ rfi, error });
        return;
      }
    }
    navigate(`/rfis/${rfi.id}`);
  }
  return { after, failure, setFailure, submitting: submit.isPending };
}

export function RfiCreatePage() {
  const packages = usePackages();
  const layers = useLayers();
  const create = useCreateRfi();
  const flow = useSaveFlow();

  if (packages.isPending || layers.isPending) return <Loading />;
  if (packages.isError || layers.isError) {
    return <ErrorAlert error={packages.error ?? layers.error} title="Could not load the form" />;
  }
  const only = packages.data.length === 1 ? String(packages.data[0].id) : '';

  return (
    <>
      <PageHeader
        title="Raise RFI"
        subtitle="Request an inspection of a finished stretch of one layer."
      />
      <SubmitFailure failure={flow.failure} />
      {!flow.failure && (
        <RfiForm
          mode="create"
          initial={{ packageId: only, layerId: '', from: '', to: '', description: '' }}
          packages={packages.data}
          layers={layers.data}
          saving={create.isPending || flow.submitting}
          error={create.error}
          cancelTo="/rfis"
          onSave={async (values, andSubmit) => {
            const body = {
              packageId: Number(values.packageId),
              layerId: Number(values.layerId),
              from: values.from,
              to: values.to,
            };
            if (values.description.trim() !== '') body.description = values.description.trim();
            let rfi;
            try {
              rfi = await create.mutateAsync(body);
            } catch {
              return; // shown by the form (create.error)
            }
            await flow.after(rfi, andSubmit);
          }}
        />
      )}
    </>
  );
}

export function RfiEditPage() {
  const { id } = useParams();
  const rfi = useRfi(id);
  const packages = usePackages();
  const layers = useLayers();
  const edit = useEditRfi(id);
  const flow = useSaveFlow();

  if (rfi.isPending || packages.isPending || layers.isPending) return <Loading />;
  const loadError = rfi.error ?? packages.error ?? layers.error;
  if (loadError) return <ErrorAlert error={loadError} title="Could not load the RFI" />;
  const current = rfi.data;

  return (
    <>
      <PageHeader title={`Edit ${current.number}`} subtitle="Only drafts can be edited." />
      <SubmitFailure failure={flow.failure} />
      {!current.allowedActions.includes(RFI_ACTIONS.EDIT) ? (
        <div className="max-w-2xl space-y-3">
          <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            This RFI cannot be edited by you in its current state.
          </p>
          <Link to={`/rfis/${current.id}`} className="text-sm text-sky-700 underline">
            Back to {current.number}
          </Link>
        </div>
      ) : (
        !flow.failure && (
          <RfiForm
            key={current.version}
            mode="edit"
            initial={{
              packageId: String(current.packageId),
              layerId: String(current.layer.id),
              from: current.chainage.from,
              to: current.chainage.to,
              description: current.description ?? '',
            }}
            packages={packages.data}
            layers={layers.data}
            saving={edit.isPending || flow.submitting}
            error={edit.error}
            cancelTo={`/rfis/${current.id}`}
            onSave={async (values, andSubmit) => {
              let saved;
              try {
                saved = await edit.mutateAsync({
                  expectedVersion: current.version,
                  from: values.from,
                  to: values.to,
                  description: values.description.trim(),
                });
              } catch {
                return; // shown by the form (edit.error)
              }
              await flow.after(saved, andSubmit);
            }}
          />
        )
      )}
    </>
  );
}
