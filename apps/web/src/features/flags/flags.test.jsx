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
import { flag } from '../../test/m9Fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const FLAG = flag();
const CLEAR = `POST /api/v1/risk-flags/${FLAG.id}/clear`;
const REVOKE = `POST /api/v1/risk-flags/${FLAG.id}/revoke`;
const type = (element, value) => fireEvent.change(element, { target: { value } });

function openFlags(user, extra = {}) {
  const server = fakeServer({
    ...signedInAs(user),
    ...REFERENCE,
    'GET /api/v1/risk-flags': () => ({ flags: [FLAG] }),
    ...extra,
  });
  render(<App initialEntries={['/risk-flags']} />);
  return server;
}

describe('risk flags page', () => {
  it('lists open flags with cause and shows the open count in the navigation', async () => {
    const server = openFlags(USERS.engineer);
    const table = await screen.findByRole('table', { name: 'Risk flags' });
    expect(within(table).getByRole('link', { name: FLAG.rfi.number })).toBeInTheDocument();
    expect(within(table).getByText('GSB revoked')).toBeInTheDocument();
    expect(within(table).getByText(/lab LAB-118/)).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const link = within(nav).getByRole('link', { name: /^Risk flags/ });
    await waitFor(() => expect(link).toHaveTextContent(/^Risk flags\s*1 open$/));
    expect(server.calls('GET /api/v1/risk-flags').map((r) => r.url)).toContain(
      '/api/v1/risk-flags?open=true',
    );
  });

  it('clears with a note, and shows CLEAR_GUARD verbatim with what it means', async () => {
    const guard = 'Cannot clear: GSB approval at risk on 10+300 to 10+400';
    let calls = 0;
    const server = openFlags(USERS.engineer, {
      [CLEAR]: () => {
        calls += 1;
        return calls === 1
          ? apiError(422, 'CLEAR_GUARD', guard)
          : { flag: flag({ open: false, resolution: 'CLEARED' }) };
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: /Clear flag on WMM/ }));
    const form = screen.getByRole('form', { name: 'Clear risk flag' });
    fireEvent.click(within(form).getByRole('button', { name: 'Clear flag' }));
    expect(within(form).getByText('Say how the lower layer was made good.')).toBeInTheDocument();
    expect(server.calls(CLEAR)).toHaveLength(0);

    type(within(form).getByLabelText(/Note/), 'GSB rework approved');
    fireEvent.click(within(form).getByRole('button', { name: 'Clear flag' }));
    const alert = await within(form).findByRole('alert');
    expect(alert).toHaveTextContent(guard);
    expect(alert).toHaveTextContent(/layer below \(GSB\) is certified again/);
    expect(server.calls(CLEAR)[0].body).toEqual({ note: 'GSB rework approved' });

    fireEvent.click(within(form).getByRole('button', { name: 'Clear flag' }));
    expect(await screen.findByText(/Risk flag on 10\+300 – 10\+400 cleared/)).toBeInTheDocument();
    expect(server.calls(CLEAR)).toHaveLength(2);
  });

  it('revokes the flagged approval with the flagged RFI version', async () => {
    const server = openFlags(USERS.engineer, {
      [REVOKE]: () => ({
        flag: flag({ open: false, resolution: 'REVOKED' }),
        pieces: 1,
        reworkIds: ['77777777-7777-4777-8777-777777777777'],
        flagsRaised: 2,
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: /Revoke approval under flag/ }));
    const form = screen.getByRole('form', { name: 'Revoke flagged approval' });
    type(within(form).getByLabelText(/Reason/), 'Rework will relay WMM');
    fireEvent.click(within(form).getByRole('button', { name: 'Confirm revocation' }));
    expect(await screen.findByText(/2 new risk flags raised/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'draft 1' })).toHaveAttribute(
      'href',
      '/rfis/77777777-7777-4777-8777-777777777777',
    );
    expect(server.calls(REVOKE)[0].body).toEqual({
      expectedVersion: 6,
      reason: 'Rework will relay WMM',
    });
  });

  it('offers no flag actions to non-engineers', async () => {
    openFlags(USERS.pm);
    await screen.findByRole('table', { name: 'Risk flags' });
    expect(screen.queryByRole('button', { name: /Clear flag on/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Revoke approval under flag/ })).toBeNull();
  });
});

describe('flags card on the RFI detail', () => {
  it('offers clear but not revoke when the flagged RFI is no longer approved', async () => {
    const rfi = rfiDetail({
      status: 'INSPECTED',
      flags: [flag({ rfi: { ...FLAG.rfi, status: 'REVOKED' } })],
      allowedActions: [],
    });
    const server = fakeServer({
      ...signedInAs(USERS.engineer),
      ...REFERENCE,
      [`GET /api/v1/rfis/${rfi.id}`]: () => ({ rfi }),
      [CLEAR]: () => ({ flag: flag({ open: false }) }),
    });
    render(<App initialEntries={[`/rfis/${rfi.id}`]} />);
    const card = await screen.findByRole('region', { name: /Risk flags/ });
    expect(within(card).queryByRole('button', { name: /Revoke approval under flag/ })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: /Clear flag on WMM/ }));
    type(within(card).getByLabelText(/Note/), 'GSB re-approved');
    fireEvent.click(within(card).getByRole('button', { name: 'Clear flag' }));
    expect(await within(card).findByText(/cleared/)).toBeInTheDocument();
    await waitFor(() => expect(server.calls(CLEAR)).toHaveLength(1));
  });
});
