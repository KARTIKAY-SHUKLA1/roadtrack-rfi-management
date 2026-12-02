// Layer order (top to bottom on screen; the API takes bottom..top). Once any
// RFI exists the order is frozen by the server; the screen then only explains
// why. Reordering is by Up/Down buttons (keyboard friendly, no drag and drop).
import { useState } from 'react';
import { Button } from '../../components/Button.jsx';
import { TextField } from '../../components/Field.jsx';
import { Card, ErrorAlert, Loading, SuccessNote } from '../../components/Feedback.jsx';
import { useAdminMutation, useAdminQuery } from './api.js';

/** Layers top (highest sequence) first. */
const topFirst = (layers) => [...layers].sort((a, b) => b.sequence - a.sequence);

function OrderEditor({ layers, frozen }) {
  const [order, setOrder] = useState(() => topFirst(layers));
  const [saved, setSaved] = useState(false);
  const save = useAdminMutation(
    (api, layerIds) => api.put('/admin/layers/order', { layerIds }),
    ['layers'],
  );
  const changed = order.some((l, i) => l.id !== topFirst(layers)[i].id);

  const move = (index, delta) => {
    setSaved(false);
    setOrder((current) => {
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item);
      return next;
    });
  };

  return (
    <Card title="Layer order (top to bottom)" id="layer-order">
      {frozen && (
        <p
          className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          data-testid="frozen-note"
        >
          The layer order is frozen because RFIs already exist: changing it would change which layer
          each RFI depends on. Layers can no longer be reordered or added.
        </p>
      )}
      <ErrorAlert error={save.error} className="mb-4" />
      {saved && <SuccessNote className="mb-4">Layer order saved.</SuccessNote>}
      <ol className="divide-y divide-slate-100 rounded-md border border-slate-200">
        {order.map((layer, i) => (
          <li key={layer.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <div className="flex items-center gap-3">
              <span className="w-6 text-right text-xs tabular-nums text-slate-500">{i + 1}</span>
              <span className="font-medium text-slate-900">{layer.name}</span>
              <span className="font-mono text-xs text-slate-500">{layer.code}</span>
            </div>
            <div className="flex gap-1">
              <Button
                variant="ghost"
                onClick={() => move(i, -1)}
                disabled={frozen || i === 0}
                aria-label={`Move ${layer.name} up`}
              >
                ↑
              </Button>
              <Button
                variant="ghost"
                onClick={() => move(i, 1)}
                disabled={frozen || i === order.length - 1}
                aria-label={`Move ${layer.name} down`}
              >
                ↓
              </Button>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-4 flex gap-2">
        <Button
          onClick={() =>
            save.mutate(order.map((l) => l.id).reverse(), { onSuccess: () => setSaved(true) })
          }
          disabled={frozen || !changed}
          busy={save.isPending}
        >
          Save order
        </Button>
        <Button
          variant="ghost"
          onClick={() => setOrder(topFirst(layers))}
          disabled={frozen || !changed}
        >
          Undo changes
        </Button>
      </div>
    </Card>
  );
}

function AddLayerForm({ frozen }) {
  const [values, setValues] = useState({ code: '', name: '' });
  const add = useAdminMutation((api, body) => api.post('/admin/layers', body), ['layers']);
  return (
    <Card title="Add a layer" id="add-layer">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate(
            { code: values.code.trim(), name: values.name.trim() },
            { onSuccess: () => setValues({ code: '', name: '' }) },
          );
        }}
      >
        <p className="text-sm text-slate-500">A new layer is added on top.</p>
        <ErrorAlert error={add.error} />
        <fieldset disabled={frozen} className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Code"
            required
            value={values.code}
            onChange={(e) => setValues((v) => ({ ...v, code: e.target.value }))}
          />
          <TextField
            label="Name"
            required
            value={values.name}
            onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))}
          />
        </fieldset>
        <Button type="submit" disabled={frozen} busy={add.isPending}>
          Add layer
        </Button>
      </form>
    </Card>
  );
}

export function LayersPage() {
  const layers = useAdminQuery('layers');
  if (layers.isPending) return <Loading label="Loading layers…" />;
  if (layers.isError) return <ErrorAlert error={layers.error} title="Could not load layers" />;
  const { frozen } = layers.data;
  // the editor restarts from the server's order whenever it changes
  const key = layers.data.layers.map((l) => `${l.id}:${l.sequence}`).join(',');
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <OrderEditor key={key} layers={layers.data.layers} frozen={frozen} />
      <AddLayerForm frozen={frozen} />
    </div>
  );
}
