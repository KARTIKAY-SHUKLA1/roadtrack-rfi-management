// Development clock (C10): moves "now" forward for demos of stuck stretches
// and history. Not available in production (the API answers 404).
import { useState } from 'react';
import { Button } from '../../components/Button.jsx';
import { TextField } from '../../components/Field.jsx';
import { Card, ErrorAlert, Loading, SuccessNote } from '../../components/Feedback.jsx';
import { formatDateTime, istLocalToIso } from '../../lib/format.js';
import { useAdminMutation, useAdminQuery } from './api.js';

const hours = (ms) => Math.round((ms / 3_600_000) * 100) / 100;

export function ClockPage() {
  const clock = useAdminQuery('clock', { staleTime: 0 });
  const [advance, setAdvance] = useState('24');
  const [when, setWhen] = useState('');
  const [done, setDone] = useState(null);
  const move = useAdminMutation((api, body) => api.post('/admin/clock', body), ['clock']);

  if (clock.isPending) return <Loading label="Loading the clock…" />;
  if (clock.isError) {
    if (clock.error?.status === 404) {
      return (
        <Card title="Development clock" id="clock">
          <p className="text-sm text-slate-600">
            The development clock is not available on this server (it never is in production).
          </p>
        </Card>
      );
    }
    return <ErrorAlert error={clock.error} title="Could not load the clock" />;
  }

  const run = (body) => {
    setDone(null);
    move.mutate(body, { onSuccess: (data) => setDone(`Clock now ${formatDateTime(data.now)}.`) });
  };
  const iso = istLocalToIso(when);
  const advanceHours = Number(advance);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Development clock" id="clock">
        <dl className="space-y-2 text-sm">
          <div>
            <dt className="text-slate-500">Server time used by commands</dt>
            <dd className="text-lg font-semibold text-slate-900">
              {formatDateTime(clock.data.now, { seconds: true })}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Offset from real time</dt>
            <dd>{hours(clock.data.offsetMs)} hours</dd>
          </div>
        </dl>
        <p className="mt-4 text-xs text-slate-500">
          The clock only moves forward: history never goes back in time.
        </p>
      </Card>
      <Card title="Move the clock" id="move-clock">
        <div className="space-y-5">
          <ErrorAlert error={move.error} />
          <SuccessNote>{done}</SuccessNote>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              run({ advanceHours });
            }}
          >
            <TextField
              label="Advance by (hours)"
              type="number"
              min="0.01"
              step="any"
              value={advance}
              onChange={(e) => setAdvance(e.target.value)}
              className="w-40"
            />
            <Button type="submit" busy={move.isPending} disabled={!(advanceHours > 0)}>
              Advance
            </Button>
          </form>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (iso) run({ now: iso });
            }}
          >
            <TextField
              label="Set to (IST)"
              type="datetime-local"
              value={when}
              onChange={(e) => setWhen(e.target.value)}
              className="w-64"
            />
            <Button type="submit" variant="secondary" busy={move.isPending} disabled={!iso}>
              Set time
            </Button>
          </form>
        </div>
      </Card>
    </div>
  );
}
