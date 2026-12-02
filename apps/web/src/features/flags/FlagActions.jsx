// Actions on one risk flag (Variant B recovery), shared by the risk-flags
// page and the flags card of the RFI detail:
//   Clear   with a note, once the layer below is certified again (CLEAR_GUARD)
//   Revoke  the flagged approval itself, with a reason
// Server refusals are shown verbatim.
import { useState } from 'react';
import { Link } from 'react-router';
import { ERROR_CODES } from '@roadtrack/shared';
import { Button } from '../../components/Button.jsx';
import { TextAreaField } from '../../components/Field.jsx';
import { ErrorAlert } from '../../components/Feedback.jsx';
import { isApiError } from '../../lib/errors.js';
import { useClearFlag, useRevokeFlag } from './api.js';

export const FLAG_ACTION = Object.freeze({ CLEAR: 'clear', REVOKE: 'revoke' });

/** The buttons; `open` is the action whose form is showing. */
export function FlagActionButtons({ flag, allowed, open, onOpen }) {
  if (!allowed.clear && !allowed.revoke) return null;
  const label = `${flag.layer} ${flag.chainage.from} to ${flag.chainage.to}`;
  return (
    <div className="flex flex-wrap gap-2">
      {allowed.clear && (
        <Button
          variant="secondary"
          className="px-2.5 py-1 text-xs"
          aria-expanded={open === FLAG_ACTION.CLEAR}
          aria-label={`Clear flag on ${label}`}
          onClick={() => onOpen(open === FLAG_ACTION.CLEAR ? null : FLAG_ACTION.CLEAR)}
        >
          Clear
        </Button>
      )}
      {allowed.revoke && (
        <Button
          variant="danger"
          className="px-2.5 py-1 text-xs"
          aria-expanded={open === FLAG_ACTION.REVOKE}
          aria-label={`Revoke approval under flag on ${label}`}
          onClick={() => onOpen(open === FLAG_ACTION.REVOKE ? null : FLAG_ACTION.REVOKE)}
        >
          Revoke
        </Button>
      )}
    </div>
  );
}

function ClearGuardAlert({ error, flag }) {
  return (
    <div
      role="alert"
      className="rounded-md border-2 border-orange-400 bg-orange-50 px-4 py-3 text-sm text-orange-950"
    >
      <p className="font-semibold">Cannot clear this flag yet</p>
      <p className="mt-1">{error.message}</p>
      <p className="mt-2 text-xs">
        A flag on {flag.layer} can only be cleared once the layer below ({flag.cause.layer}) is
        certified again over this stretch: approve its rework RFI first, or revoke this approval
        instead.
      </p>
    </div>
  );
}

/** The form of one action. onDone(message) after success. */
export function FlagActionForm({ flag, action, onClose, onDone }) {
  const [text, setText] = useState('');
  const [attempted, setAttempted] = useState(false);
  const clear = useClearFlag();
  const revoke = useRevokeFlag();
  const isClear = action === FLAG_ACTION.CLEAR;
  const mutation = isClear ? clear : revoke;
  const value = text.trim();

  function onSubmit(event) {
    event.preventDefault();
    setAttempted(true);
    if (value === '') return;
    if (isClear) {
      clear.mutate(
        { flag, note: value },
        {
          onSuccess: () =>
            onDone(`Risk flag on ${flag.chainage.from} – ${flag.chainage.to} cleared.`),
        },
      );
    } else {
      revoke.mutate(
        { flag, reason: value },
        {
          onSuccess: (result) =>
            onDone(
              <>
                Approval of {flag.rfi.number} revoked under the flag
                {result.reworkIds?.length > 0 && (
                  <>
                    {'; rework '}
                    {result.reworkIds.map((id, i) => (
                      <span key={id}>
                        {i > 0 && ', '}
                        <Link to={`/rfis/${id}`} className="font-medium underline">
                          draft {i + 1}
                        </Link>
                      </span>
                    ))}{' '}
                    created
                  </>
                )}
                {'. '}
                {result.flagsRaised ?? 0} new risk flag{result.flagsRaised === 1 ? '' : 's'} raised
                on the layers above.
              </>,
            ),
        },
      );
    }
  }

  const guard = isApiError(mutation.error, ERROR_CODES.CLEAR_GUARD) ? mutation.error : null;

  return (
    <form
      noValidate
      onSubmit={onSubmit}
      aria-label={isClear ? 'Clear risk flag' : 'Revoke flagged approval'}
      className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-4"
    >
      <h3 className="text-sm font-semibold text-slate-900">
        {isClear ? 'Clear risk flag' : 'Revoke the flagged approval'}
      </h3>
      {isClear ? (
        <p className="text-sm text-slate-600">
          {flag.rfi.number} on {flag.chainage.from} – {flag.chainage.to} stays approved. Clearing
          records that the {flag.cause.layer} below has been certified again here.
        </p>
      ) : (
        <p className="text-sm text-slate-600">
          The approval of {flag.rfi.number} is withdrawn on its flagged stretch: the RFI is revoked
          there, a rework draft is created for the contractor and the layers above become at risk.
          This cannot be undone.
        </p>
      )}
      {guard ? (
        <ClearGuardAlert error={guard} flag={flag} />
      ) : (
        <ErrorAlert error={mutation.error} />
      )}
      <TextAreaField
        label={isClear ? 'Note' : 'Reason'}
        required
        value={text}
        onChange={(e) => setText(e.target.value)}
        error={
          attempted && value === ''
            ? isClear
              ? 'Say how the lower layer was made good.'
              : 'Give the reason for the revocation.'
            : null
        }
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={isClear ? 'primary' : 'danger'} busy={mutation.isPending}>
          {isClear ? 'Clear flag' : 'Confirm revocation'}
        </Button>
        <Button variant="ghost" onClick={onClose} disabled={mutation.isPending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
