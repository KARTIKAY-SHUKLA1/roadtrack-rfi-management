// Variant B: revoke (part of) an approval after a failed lab test. The
// engineer first previews the impact (GET /revocation-impact, writes
// nothing): the RFI's status afterwards, the rework draft, the approvals
// above that become at risk, affected drafts and km done per layer before
// and after. "Confirm revocation" is enabled only while the preview on
// screen matches the range entered.
import { useState } from 'react';
import { ERROR_CODES } from '@roadtrack/shared';
import { Button } from '../../components/Button.jsx';
import { TextAreaField, TextField } from '../../components/Field.jsx';
import { ErrorAlert } from '../../components/Feedback.jsx';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { formatKm } from '../../lib/format.js';
import { isApiError } from '../../lib/errors.js';
import { useRevocationPreview, useRevokeRfi } from './api.js';
import { checkRange } from './chainage.js';

const signedKm = (km) => (km > 0 ? `+${formatKm(km)}` : km < 0 ? `−${formatKm(-km)}` : '±0 km');

function ImpactPreview({ impact }) {
  const drops = impact.kmImpactByLayer.filter((k) => k.deltaKm !== 0);
  return (
    <section
      aria-label="Revocation impact"
      className="space-y-4 rounded-md border border-red-200 bg-white p-4 text-sm"
    >
      <h4 className="font-semibold text-slate-900">
        Impact of revoking {impact.range.from} – {impact.range.to}
      </h4>
      <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[auto_1fr]">
        <dt className="text-slate-500">{impact.rfi.number} becomes</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <StatusBadge status={impact.statusAfter} />
          <span className="text-xs text-slate-500">
            {impact.fullyRevoked
              ? 'the whole approval is withdrawn'
              : 'the rest of the approval stands'}
          </span>
        </dd>
        <dt className="text-slate-500">Rework draft</dt>
        <dd>
          <span className="font-mono text-xs font-medium">{impact.rework.number}</span> on{' '}
          <span className="font-mono text-xs">
            {impact.rework.from} – {impact.rework.to}
          </span>{' '}
          for the contractor
        </dd>
      </dl>

      <div>
        <h5 className="font-medium text-slate-900">
          Approvals above put at risk ({impact.flagsToRaise.length})
        </h5>
        {impact.flagsToRaise.length === 0 ? (
          <p className="mt-1 text-slate-500">No approved layer above overlaps this stretch.</p>
        ) : (
          <ul className="mt-1 space-y-1" aria-label="Flags to be raised">
            {impact.flagsToRaise.map((f) => (
              <li
                key={`${f.rfi.id}-${f.range.start}`}
                className="flex flex-wrap items-center gap-2 rounded border border-orange-300 bg-orange-50 px-2 py-1"
              >
                <span className="rounded-full bg-orange-500 px-2 py-0.5 text-xs font-medium text-white">
                  At risk
                </span>
                <span className="font-mono text-xs">{f.rfi.number}</span>
                <span className="text-slate-700">
                  {f.rfi.layer} · {f.from} – {f.to}
                </span>
              </li>
            ))}
          </ul>
        )}
        {impact.flagsToResolve.length > 0 && (
          <p className="mt-1 text-xs text-slate-600">
            {impact.flagsToResolve.length} existing risk flag
            {impact.flagsToResolve.length === 1 ? '' : 's'} on this RFI will be closed (
            {[...new Set(impact.flagsToResolve.map((f) => f.resolution.toLowerCase()))].join(', ')}
            ).
          </p>
        )}
      </div>

      {impact.affectedDrafts.length > 0 && (
        <div>
          <h5 className="font-medium text-slate-900">
            Drafts affected ({impact.affectedDrafts.length})
          </h5>
          <ul className="mt-1 space-y-1">
            {impact.affectedDrafts.map((d) => (
              <li key={d.rfi.id} className="rounded border border-amber-200 bg-amber-50 px-2 py-1">
                <span className="font-mono text-xs">{d.rfi.number}</span>{' '}
                <span className="text-xs text-slate-600">
                  ({d.from} – {d.to})
                </span>
                <p className="text-xs text-amber-950">{d.message}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h5 className="font-medium text-slate-900">Km done per layer</h5>
        <table className="mt-1 w-full text-xs">
          <caption className="sr-only">Certified km before and after the revocation</caption>
          <thead className="text-left text-slate-500">
            <tr>
              <th scope="col" className="py-1 pr-2 font-medium">
                Layer
              </th>
              <th scope="col" className="py-1 pr-2 text-right font-medium">
                Before
              </th>
              <th scope="col" className="py-1 pr-2 text-right font-medium">
                After
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Change
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 tabular-nums">
            {impact.kmImpactByLayer.map((k) => (
              <tr
                key={k.layer}
                className={k.deltaKm < 0 ? 'bg-red-50 font-semibold text-red-900' : ''}
              >
                <th scope="row" className="py-1 pr-2 text-left font-medium">
                  {k.layer}
                </th>
                <td className="py-1 pr-2 text-right">{formatKm(k.certifiedKmBefore)}</td>
                <td className="py-1 pr-2 text-right">{formatKm(k.certifiedKmAfter)}</td>
                <td className="py-1 text-right">{signedKm(k.deltaKm)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {drops.length === 0 && (
          <p className="mt-1 text-xs text-slate-500">Km done does not change on any layer.</p>
        )}
      </div>
    </section>
  );
}

/**
 * @param {{ rfi: object, onCancel: () => void, onDone: (node) => void,
 *   onStale: (error) => void }} props
 */
export function RevokeForm({ rfi, onCancel, onDone, onStale }) {
  const approved = rfi.approval?.chainage ?? rfi.chainage;
  const [values, setValues] = useState({
    from: approved.from,
    to: approved.to,
    reason: '',
    labTestRef: '',
  });
  const [attempted, setAttempted] = useState(false);
  const [previewed, setPreviewed] = useState(null); // the "from|to" the preview is for
  const preview = useRevocationPreview(rfi);
  const revoke = useRevokeRfi(rfi);
  const set = (key) => (e) => setValues((v) => ({ ...v, [key]: e.target.value }));

  const from = values.from.trim();
  const to = values.to.trim();
  const { range, fromError, toError } = checkRange(from, to);
  const key = `${from}|${to}`;
  const current = preview.isSuccess && previewed === key ? preview.data : null;
  const reason = values.reason.trim();
  const labTestRef = values.labTestRef.trim();

  function onPreview() {
    if (!range) {
      setAttempted(true);
      return;
    }
    revoke.reset();
    setPreviewed(key);
    preview.mutate({ from, to });
  }

  function onConfirm(event) {
    event.preventDefault();
    setAttempted(true);
    if (!current || reason === '' || labTestRef === '') return;
    revoke.mutate(
      { from, to, reason, labTestRef },
      {
        onSuccess: (result) => onDone({ ...result, range: { from, to } }),
        onError: (error) => {
          if (isApiError(error, ERROR_CODES.STALE_RFI)) onStale(error);
        },
      },
    );
  }

  const revokeError =
    revoke.error && !isApiError(revoke.error, ERROR_CODES.STALE_RFI) ? revoke.error : null;

  return (
    <form
      noValidate
      onSubmit={onConfirm}
      aria-label="Revoke approval"
      className="mt-4 space-y-4 rounded-md border border-red-200 bg-red-50/40 p-4"
    >
      <div>
        <h3 className="text-sm font-semibold text-red-950">Revoke approval (failed lab test)</h3>
        <p className="mt-1 text-sm text-slate-600">
          Withdraw the approval of {rfi.layer.name} on a stretch of {approved.from} to {approved.to}
          . The stretch goes back to the contractor as a rework draft, and approved layers above it
          become <span className="font-medium text-orange-800">at risk</span>. Preview the impact
          before confirming.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Revoke from"
          required
          inputClassName="font-mono"
          value={values.from}
          onChange={set('from')}
          error={attempted || values.from ? fromError : null}
        />
        <TextField
          label="Revoke to"
          required
          inputClassName="font-mono"
          value={values.to}
          onChange={set('to')}
          error={attempted || values.to ? toError : null}
        />
        <TextField
          label="Lab test reference"
          required
          placeholder="e.g. LAB/GSB/2026/118"
          value={values.labTestRef}
          onChange={set('labTestRef')}
          error={attempted && labTestRef === '' ? 'Give the failed lab test reference.' : null}
        />
        <TextAreaField
          label="Reason"
          required
          rows={2}
          value={values.reason}
          onChange={set('reason')}
          error={attempted && reason === '' ? 'Say what the lab test found.' : null}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" onClick={onPreview} busy={preview.isPending}>
          {preview.isPending ? 'Previewing…' : 'Preview impact'}
        </Button>
        {!current && !preview.isPending && (
          <span className="text-xs text-slate-500">
            {preview.isSuccess
              ? 'The range changed: preview again before confirming.'
              : 'Confirming is possible once the impact has been previewed.'}
          </span>
        )}
      </div>
      {preview.isError && previewed === key && <ErrorAlert error={preview.error} />}
      {current && <ImpactPreview impact={current} />}
      {revokeError && <ErrorAlert error={revokeError} title="The revocation was refused" />}
      <div className="flex flex-wrap gap-2 border-t border-red-100 pt-4">
        <Button type="submit" variant="danger" disabled={!current} busy={revoke.isPending}>
          Confirm revocation
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={revoke.isPending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
