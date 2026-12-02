// The RFI's commands. Buttons come only from rfi.allowedActions (the server's
// state machine, ARCHITECTURE §18); this panel never decides what is allowed.
// Every command carries the version on screen (expectedVersion). When another
// user acted first the server answers 409 STALE_RFI: its message is shown
// prominently and the RFI is refetched.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ERROR_CODES, RFI_ACTIONS } from '@roadtrack/shared';
import { Button } from '../../components/Button.jsx';
import { ChainageBar } from '../../components/ChainageBar.jsx';
import { TextAreaField, TextField } from '../../components/Field.jsx';
import { ErrorAlert, SuccessNote } from '../../components/Feedback.jsx';
import { istLocalToIso } from '../../lib/format.js';
import { isApiError } from '../../lib/errors.js';
import { useRfiCommand } from './api.js';
import { checkRange } from './chainage.js';
import { RevokeForm } from './RevokeForm.jsx';

const A = RFI_ACTIONS;

/** Order and wording of the actions (revoke is Variant B, after a failed lab test). */
const ACTIONS = [
  { action: A.SUBMIT, label: 'Submit for inspection', variant: 'primary' },
  { action: A.SCHEDULE, label: 'Schedule inspection', variant: 'primary' },
  { action: A.INSPECT, label: 'Record inspection', variant: 'primary' },
  { action: A.APPROVE, label: 'Approve', variant: 'success' },
  { action: A.PART_APPROVE, label: 'Approve part', variant: 'secondary' },
  { action: A.REJECT, label: 'Reject', variant: 'danger' },
  { action: A.REVISE, label: 'Create revision', variant: 'primary' },
  { action: A.REVOKE, label: 'Revoke approval', variant: 'danger' },
  { action: A.EDIT, label: 'Edit draft', variant: 'secondary', link: true },
];

const DONE = {
  [A.SUBMIT]: 'RFI submitted for inspection.',
  [A.SCHEDULE]: 'Inspection scheduled.',
  [A.INSPECT]: 'Inspection recorded.',
  [A.APPROVE]: 'RFI approved.',
  [A.PART_APPROVE]: 'Part approved; the rest went back to the contractor as new revisions.',
  [A.REJECT]: 'RFI rejected.',
};

function FormShell({ title, children, onSubmit, onCancel, submitLabel, variant, busy, error }) {
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      aria-label={title}
      className="mt-4 space-y-4 rounded-md border border-slate-200 bg-slate-50 p-4"
    >
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      {error && <ErrorAlert error={error} />}
      {children}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={variant} busy={busy}>
          {submitLabel}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function PartApproveFields({ rfi, values, setValues, attempted }) {
  const { range, fromError, toError } = checkRange(values.from, values.to);
  const inside = range && range.start >= rfi.range.start && range.end <= rfi.range.end;
  const set = (key) => (e) => setValues((v) => ({ ...v, [key]: e.target.value }));
  return (
    <>
      <p className="text-sm text-slate-600">
        Approve one part of {rfi.chainage.from} to {rfi.chainage.to}. The rest goes back to the
        contractor as new draft revisions.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Approve from"
          required
          placeholder={rfi.chainage.from}
          inputClassName="font-mono"
          value={values.from}
          onChange={set('from')}
          error={attempted || values.from ? fromError : null}
        />
        <TextField
          label="Approve to"
          required
          placeholder={rfi.chainage.to}
          inputClassName="font-mono"
          value={values.to}
          onChange={set('to')}
          error={attempted || values.to ? toError : null}
        />
      </div>
      {inside ? (
        <ChainageBar range={rfi.range} approved={range} />
      ) : (
        <p className="text-xs text-slate-500">
          {range
            ? `The preview needs a range within ${rfi.chainage.from} to ${rfi.chainage.to}.`
            : 'Enter the part to approve to preview approved and leftover stretches.'}
        </p>
      )}
      <TextAreaField
        label="Reason for the part not approved"
        required
        value={values.reason}
        onChange={set('reason')}
      />
    </>
  );
}

/** The input form of one action; returns the request body, or null when incomplete. */
function ActionForm({ rfi, action, command, onCancel }) {
  const [values, setValues] = useState({ when: '', notes: '', reason: '', from: '', to: '' });
  const [attempted, setAttempted] = useState(false);
  const set = (key) => (e) => setValues((v) => ({ ...v, [key]: e.target.value }));
  const busy = command.isPending;
  const error =
    command.error && !isApiError(command.error, ERROR_CODES.STALE_RFI) ? command.error : null;

  const run = (body) => {
    setAttempted(true);
    if (body !== null) command.mutate({ action, body });
  };
  const shell = { onCancel, busy, error };

  switch (action) {
    case A.SUBMIT:
      return (
        <FormShell
          {...shell}
          title="Submit for inspection"
          submitLabel="Submit"
          variant="primary"
          onSubmit={() => run({})}
        >
          <p className="text-sm text-slate-600">
            Submit {rfi.number} ({rfi.chainage.from} to {rfi.chainage.to}) to the engineer? It can
            no longer be edited afterwards.
          </p>
        </FormShell>
      );
    case A.SCHEDULE: {
      const iso = istLocalToIso(values.when);
      return (
        <FormShell
          {...shell}
          title="Schedule inspection"
          submitLabel="Schedule"
          variant="primary"
          onSubmit={() => run(iso ? { scheduledFor: iso } : null)}
        >
          <TextField
            type="datetime-local"
            label="Inspection date and time (IST)"
            required
            value={values.when}
            onChange={set('when')}
            error={attempted && !iso ? 'Choose a date and time.' : null}
          />
        </FormShell>
      );
    }
    case A.INSPECT: {
      const notes = values.notes.trim();
      return (
        <FormShell
          {...shell}
          title="Record inspection"
          submitLabel="Save inspection"
          variant="primary"
          onSubmit={() => run(notes ? { inspectionNotes: notes } : null)}
        >
          <TextAreaField
            label="Inspection notes"
            required
            rows={4}
            value={values.notes}
            onChange={set('notes')}
            error={attempted && !notes ? 'Write what was inspected and found.' : null}
          />
        </FormShell>
      );
    }
    case A.APPROVE:
      return (
        <FormShell
          {...shell}
          title="Approve RFI"
          submitLabel="Confirm approval"
          variant="success"
          onSubmit={() => run({})}
        >
          <p className="text-sm text-slate-600">
            Approve the full range {rfi.chainage.from} to {rfi.chainage.to} of {rfi.layer.name}?
          </p>
        </FormShell>
      );
    case A.REJECT: {
      const reason = values.reason.trim();
      return (
        <FormShell
          {...shell}
          title="Reject RFI"
          submitLabel="Reject"
          variant="danger"
          onSubmit={() => run(reason ? { reason } : null)}
        >
          <TextAreaField
            label="Reason for rejection"
            required
            value={values.reason}
            onChange={set('reason')}
            error={attempted && !reason ? 'Give the reason the contractor will see.' : null}
          />
        </FormShell>
      );
    }
    case A.PART_APPROVE: {
      const { range } = checkRange(values.from, values.to);
      const reason = values.reason.trim();
      return (
        <FormShell
          {...shell}
          title="Approve part of the RFI"
          submitLabel="Approve this part"
          variant="success"
          onSubmit={() =>
            run(range ? { from: values.from.trim(), to: values.to.trim(), reason } : null)
          }
        >
          <PartApproveFields
            rfi={rfi}
            values={values}
            setValues={setValues}
            attempted={attempted}
          />
        </FormShell>
      );
    }
    case A.REVISE:
      return (
        <FormShell
          {...shell}
          title="Create revision"
          submitLabel="Create revision"
          variant="primary"
          onSubmit={() => run({})}
        >
          <p className="text-sm text-slate-600">
            Create a new draft revision of {rfi.number} to correct the work and resubmit it.
          </p>
        </FormShell>
      );
    default:
      return null;
  }
}

export function ActionPanel({ rfi }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(null);
  const [done, setDone] = useState(null);
  const [revokeStale, setRevokeStale] = useState(null);
  const command = useRfiCommand(rfi);
  const available = ACTIONS.filter((a) => rfi.allowedActions.includes(a.action));
  const stale = isApiError(command.error, ERROR_CODES.STALE_RFI) ? command.error : revokeStale;

  const mutate = (vars) =>
    command.mutate(vars, {
      onSuccess: (result) => {
        setOpen(null);
        if (vars.action === A.REVISE) {
          navigate(`/rfis/${result.id}`);
          return;
        }
        setDone(DONE[vars.action] ?? 'Done.');
      },
      onError: (error) => {
        if (isApiError(error, ERROR_CODES.STALE_RFI)) setOpen(null);
      },
    });

  function toggle(action) {
    command.reset();
    setRevokeStale(null);
    setDone(null);
    setOpen((current) => (current === action ? null : action));
  }

  return (
    <section
      aria-labelledby="actions-heading"
      className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs"
    >
      <h2 id="actions-heading" className="text-sm font-semibold text-slate-900">
        Actions
      </h2>
      {stale && (
        <div
          role="alert"
          className="mt-3 rounded-md border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <p className="font-semibold">Someone else acted on this RFI first.</p>
          <p className="mt-1">{stale.message}</p>
          <p className="mt-1 text-xs">The RFI below has been reloaded with its current state.</p>
        </div>
      )}
      <SuccessNote className="mt-3">{done}</SuccessNote>
      {available.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">
          No actions are available to you on this RFI in its current state.
        </p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {available.map(({ action, label, variant, link }) =>
            link ? (
              <Link
                key={action}
                to={`/rfis/${rfi.id}/edit`}
                className="inline-flex items-center rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500"
              >
                {label}
              </Link>
            ) : (
              <Button
                key={action}
                variant={variant}
                aria-expanded={open === action}
                onClick={() => toggle(action)}
              >
                {label}
              </Button>
            ),
          )}
        </div>
      )}
      {open === A.REVOKE && (
        <RevokeForm
          rfi={rfi}
          onCancel={() => setOpen(null)}
          onStale={(error) => {
            setOpen(null);
            setRevokeStale(error);
          }}
          onDone={(result) => {
            setOpen(null);
            setDone(
              <>
                Approval revoked on {result.range.from} – {result.range.to}. {result.flagsRaised}{' '}
                risk flag{result.flagsRaised === 1 ? '' : 's'} raised on the layers above.{' '}
                {result.reworkId && (
                  <Link to={`/rfis/${result.reworkId}`} className="font-medium underline">
                    Open the rework draft
                  </Link>
                )}
              </>,
            );
          }}
        />
      )}
      {open && open !== A.REVOKE && (
        <ActionForm
          key={open}
          rfi={rfi}
          action={open}
          command={{ ...command, mutate }}
          onCancel={() => setOpen(null)}
        />
      )}
    </section>
  );
}
