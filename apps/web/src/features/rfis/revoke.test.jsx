import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../App.jsx';
import {
  REFERENCE,
  USERS,
  apiError,
  fakeServer,
  rfiDetail,
  signedInAs,
} from '../../test/fakeServer.js';
import { IMPACT } from '../../test/m9Fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const APPROVED = rfiDetail({
  status: 'APPROVED',
  version: 5,
  approval: {
    range: { start: 10000, end: 10500 },
    chainage: { from: '10+000', to: '10+500' },
    approvedBy: { id: 'u-e', name: 'Esha Engineer' },
    approvedAt: '2026-12-02T06:00:00.000Z',
  },
  allowedActions: ['revoke'],
});
const PATH = `/api/v1/rfis/${APPROVED.id}`;
const REWORK_ID = '66666666-6666-4666-8666-666666666666';

const type = (element, value) => fireEvent.change(element, { target: { value } });

function openRevoke(extra = {}) {
  const server = fakeServer({
    ...signedInAs(USERS.engineer),
    ...REFERENCE,
    [`GET ${PATH}`]: () => ({ rfi: APPROVED }),
    [`GET ${PATH}/revocation-impact`]: () => ({ impact: IMPACT }),
    ...extra,
  });
  render(<App initialEntries={[`/rfis/${APPROVED.id}`]} />);
  return server;
}

async function fillForm() {
  const actions = await screen.findByRole('region', { name: 'Actions' });
  fireEvent.click(within(actions).getByRole('button', { name: 'Revoke approval' }));
  const form = within(actions).getByRole('form', { name: 'Revoke approval' });
  // prefilled with the approval range
  expect(within(form).getByLabelText(/Revoke from/)).toHaveValue('10+000');
  expect(within(form).getByLabelText(/Revoke to/)).toHaveValue('10+500');
  type(within(form).getByLabelText(/Revoke from/), '10+250');
  type(within(form).getByLabelText(/Revoke to/), '10+300');
  type(within(form).getByLabelText(/Lab test reference/), 'LAB-118');
  type(within(form).getByLabelText(/Reason/), 'CBR below spec');
  return { actions, form };
}

describe('revoke dialog (Variant B)', () => {
  it('shows the impact preview before confirm, then sends the revocation', async () => {
    const server = openRevoke({
      [`POST ${PATH}/revoke`]: () => ({ rfi: APPROVED, reworkId: REWORK_ID, flagsRaised: 1 }),
    });
    const { actions, form } = await fillForm();
    const confirm = within(form).getByRole('button', { name: 'Confirm revocation' });
    expect(confirm).toBeDisabled();

    fireEvent.click(within(form).getByRole('button', { name: 'Preview impact' }));
    const impact = await within(form).findByRole('region', { name: 'Revocation impact' });
    expect(server.calls(`GET ${PATH}/revocation-impact`)[0].url).toBe(
      `${PATH}/revocation-impact?from=10%2B250&to=10%2B300`,
    );
    expect(within(impact).getByText('Partly approved')).toBeInTheDocument();
    expect(within(impact).getByText('PKG-1/GSB/0002/R1')).toBeInTheDocument();
    expect(within(impact).getByRole('list', { name: 'Flags to be raised' })).toHaveTextContent(
      'PKG-1/WMM/0001/R0',
    );
    expect(within(impact).getByText(IMPACT.affectedDrafts[0].message)).toBeInTheDocument();
    expect(
      within(impact).getByRole('row', { name: /GSB 0.5 km 0.45 km −0.05 km/ }),
    ).toBeInTheDocument();
    expect(confirm).toBeEnabled();

    // changing the range invalidates the preview
    type(within(form).getByLabelText(/Revoke to/), '10+310');
    expect(confirm).toBeDisabled();
    type(within(form).getByLabelText(/Revoke to/), '10+300');
    expect(confirm).toBeEnabled();

    fireEvent.click(confirm);
    expect(
      await within(actions).findByText(/Approval revoked on 10\+250 – 10\+300/),
    ).toHaveTextContent('1 risk flag raised');
    expect(within(actions).getByRole('link', { name: 'Open the rework draft' })).toHaveAttribute(
      'href',
      `/rfis/${REWORK_ID}`,
    );
    expect(server.calls(`POST ${PATH}/revoke`)[0].body).toEqual({
      expectedVersion: 5,
      from: '10+250',
      to: '10+300',
      reason: 'CBR below spec',
      labTestRef: 'LAB-118',
    });
    await waitFor(() => expect(server.calls(`GET ${PATH}`).length).toBeGreaterThan(1));
  });

  it('shows ALREADY_REVOKED verbatim', async () => {
    const message = 'GSB already revoked on 10+250 to 10+300';
    openRevoke({ [`POST ${PATH}/revoke`]: () => apiError(422, 'ALREADY_REVOKED', message) });
    const { form } = await fillForm();
    fireEvent.click(within(form).getByRole('button', { name: 'Preview impact' }));
    await within(form).findByRole('region', { name: 'Revocation impact' });
    fireEvent.click(within(form).getByRole('button', { name: 'Confirm revocation' }));
    const alert = await within(form).findByRole('alert');
    expect(alert).toHaveTextContent('The revocation was refused');
    expect(alert).toHaveTextContent(message);
  });
});
