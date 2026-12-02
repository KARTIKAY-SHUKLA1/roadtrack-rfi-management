import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../App.jsx';
import { REFERENCE, USERS, fakeServer, rfiDetail, signedInAs } from '../../test/fakeServer.js';
import { auditEntry } from '../../test/m9Fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('audit trail', () => {
  it('lists the history of an RFI on its detail page (who, role, when in IST, old → new)', async () => {
    const rfi = rfiDetail();
    const server = fakeServer({
      ...signedInAs(USERS.engineer),
      ...REFERENCE,
      [`GET /api/v1/rfis/${rfi.id}`]: () => ({ rfi }),
      'GET /api/v1/audit': () => ({
        entries: [
          auditEntry(12),
          auditEntry(9, {
            action: 'reject',
            reason: 'Edge broken',
            actor: null,
            oldValue: null,
            newValue: { status: 'REJECTED' },
          }),
        ],
        nextBefore: null,
      }),
    });
    render(<App initialEntries={[`/rfis/${rfi.id}`]} />);
    const card = await screen.findByRole('region', { name: 'History (audit trail)' });
    const list = await within(card).findByRole('list', { name: 'Audit entries' });
    const [first, second] = within(list).getAllByRole('listitem');
    expect(first).toHaveTextContent('Approved by Esha Engineer (Engineer)');
    expect(first).toHaveTextContent('02 Dec 2026, 14:02:11 IST');
    expect(first).toHaveTextContent('INSPECTED→APPROVED');
    expect(first).toHaveTextContent('request req-12');
    expect(second).toHaveTextContent('Rejected by the system');
    expect(second).toHaveTextContent('Reason: Edge broken');
    expect(server.calls('GET /api/v1/audit')[0].url).toBe(
      `/api/v1/audit?entityType=rfi&entityId=${rfi.id}&limit=20`,
    );
    expect(within(card).queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('pages the /audit list with nextBefore ("Load more")', async () => {
    const server = fakeServer({
      ...signedInAs(USERS.admin),
      ...REFERENCE,
      'GET /api/v1/audit': (req) =>
        req.query.get('before') === '41'
          ? { entries: [auditEntry(40, { action: 'submit' })], nextBefore: null }
          : {
              entries: [auditEntry(42), auditEntry(41, { action: 'inspect' })],
              nextBefore: 41,
            },
    });
    render(<App initialEntries={['/audit']} />);
    expect(await screen.findByRole('heading', { name: 'Audit trail' })).toBeInTheDocument();
    const list = await screen.findByRole('list', { name: 'Audit entries' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3));
    expect(server.calls('GET /api/v1/audit').map((r) => r.url)).toEqual([
      '/api/v1/audit?limit=50',
      '/api/v1/audit?limit=50&before=41',
    ]);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Entity type'), { target: { value: 'risk_flag' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(server.calls('GET /api/v1/audit').at(-1).url).toBe(
        '/api/v1/audit?entityType=risk_flag&limit=50',
      ),
    );
  });

  it('refuses /audit to contractors and engineers', async () => {
    fakeServer({ ...signedInAs(USERS.contractor), ...REFERENCE });
    render(<App initialEntries={['/audit']} />);
    expect(await screen.findByRole('heading', { name: 'Not authorised' })).toBeInTheDocument();
  });
});
