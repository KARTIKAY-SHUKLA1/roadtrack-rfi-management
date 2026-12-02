import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../App.jsx';
import {
  REFERENCE,
  USERS,
  apiError,
  fakeServer,
  reply,
  rfiDetail,
  signedInAs,
} from '../../test/fakeServer.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const type = (element, value) => fireEvent.change(element, { target: { value } });
const RFI = rfiDetail();
const DETAIL_PATH = `/api/v1/rfis/${RFI.id}`;
const summaryOf = (rfi) => {
  const { id, number, packageId, packageCode, layer, serial, revision, origin, status } = rfi;
  return {
    id,
    number,
    packageId,
    packageCode,
    layer,
    serial,
    revision,
    origin,
    status,
    range: rfi.range,
    chainage: rfi.chainage,
    lengthM: rfi.lengthM,
    version: rfi.version,
    updatedAt: rfi.updatedAt,
  };
};

describe('RFI list', () => {
  it('builds the list URL from the filters, URL-encoding chainages', async () => {
    const server = fakeServer({
      ...signedInAs(USERS.engineer),
      ...REFERENCE,
      'GET /api/v1/rfis': () => ({ rfis: [summaryOf(RFI)], truncated: false }),
    });
    render(<App initialEntries={['/rfis']} />);

    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: RFI.number })).toHaveAttribute(
      'href',
      `/rfis/${RFI.id}`,
    );
    expect(within(table).getByText('Inspected')).toBeInTheDocument();
    expect(server.calls('GET /api/v1/rfis')[0].url).toBe('/api/v1/rfis');

    const form = screen.getByRole('form', { name: 'Filter RFIs' });
    await within(form).findByRole('option', { name: 'GSB' });
    fireEvent.change(within(form).getByLabelText('Package'), { target: { value: '1' } });
    fireEvent.change(within(form).getByLabelText('Layer'), { target: { value: '3' } });
    fireEvent.change(within(form).getByLabelText('Status'), { target: { value: 'SUBMITTED' } });
    type(within(form).getByLabelText('Chainage from'), '10+000');
    type(within(form).getByLabelText('Chainage to'), '10+500');
    fireEvent.click(within(form).getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(server.calls('GET /api/v1/rfis').at(-1).url).toBe(
        '/api/v1/rfis?packageId=1&layerId=3&status=SUBMITTED&from=10%2B000&to=10%2B500',
      ),
    );
  });

  it('refuses a malformed chainage filter without calling the API', async () => {
    const server = fakeServer({
      ...signedInAs(USERS.engineer),
      ...REFERENCE,
      'GET /api/v1/rfis': () => ({ rfis: [], truncated: false }),
    });
    render(<App initialEntries={['/rfis']} />);
    const form = await screen.findByRole('form', { name: 'Filter RFIs' });
    await screen.findByText('No RFIs yet');
    type(within(form).getByLabelText('Chainage from'), '10+5');
    type(within(form).getByLabelText('Chainage to'), '10+500');
    fireEvent.click(within(form).getByRole('button', { name: 'Apply' }));
    expect(within(form).getByText(/is not a valid chainage/)).toBeInTheDocument();
    expect(server.calls('GET /api/v1/rfis')).toHaveLength(1);
  });

  it('offers "Raise RFI" to contractors only', async () => {
    fakeServer({
      ...signedInAs(USERS.contractor),
      ...REFERENCE,
      'GET /api/v1/rfis': () => ({ rfis: [], truncated: false }),
    });
    render(<App initialEntries={['/rfis']} />);
    expect(await screen.findByRole('link', { name: 'Raise RFI' })).toHaveAttribute(
      'href',
      '/rfis/new',
    );
  });
});

describe('RFI detail action panel', () => {
  const openDetail = (rfi, extra = {}) => {
    const server = fakeServer({
      ...signedInAs(USERS.engineer),
      ...REFERENCE,
      [`GET ${DETAIL_PATH}`]: () => ({ rfi }),
      ...extra,
    });
    render(<App initialEntries={[`/rfis/${rfi.id}`]} />);
    return server;
  };
  const panel = () => screen.findByRole('region', { name: 'Actions' });

  it('renders exactly the allowed actions (revoke is not offered in this release)', async () => {
    openDetail(rfiDetail({ allowedActions: ['approve', 'reject', 'partApprove', 'revoke'] }));
    const actions = await panel();
    const names = within(actions)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(names).toEqual(['Approve', 'Approve part', 'Reject']);
    expect(screen.getByRole('heading', { name: RFI.number })).toBeInTheDocument();
  });

  it('shows no buttons when nothing is allowed', async () => {
    openDetail(rfiDetail({ status: 'APPROVED', allowedActions: [] }));
    const actions = await panel();
    expect(within(actions).queryAllByRole('button')).toHaveLength(0);
    expect(within(actions).getByText(/No actions are available/)).toBeInTheDocument();
  });

  it('schedules with an ISO date-time in IST (+05:30) and the version on screen', async () => {
    const scheduled = rfiDetail({ status: 'SCHEDULED', version: 3, allowedActions: ['inspect'] });
    const server = openDetail(
      rfiDetail({ status: 'SUBMITTED', version: 2, allowedActions: ['schedule'] }),
      { [`POST ${DETAIL_PATH}/schedule`]: () => ({ rfi: scheduled }) },
    );
    const actions = await panel();
    fireEvent.click(within(actions).getByRole('button', { name: 'Schedule inspection' }));
    type(within(actions).getByLabelText(/Inspection date and time/), '2026-12-03T10:30');
    fireEvent.click(within(actions).getByRole('button', { name: 'Schedule' }));

    await screen.findByText('Inspection scheduled.');
    const [call] = server.calls(`POST ${DETAIL_PATH}/schedule`);
    expect(call.body).toEqual({ expectedVersion: 2, scheduledFor: '2026-12-03T10:30:00+05:30' });
    expect(call.init.headers['X-CSRF-Token']).toBe('csrf-anon');
  });

  it('sends a partial approval as from/to/reason and previews approved vs leftover', async () => {
    const server = openDetail(RFI, {
      [`POST ${DETAIL_PATH}/partial-approve`]: () => ({
        rfi: rfiDetail({ status: 'PARTLY_APPROVED', allowedActions: [] }),
      }),
    });
    const actions = await panel();
    fireEvent.click(within(actions).getByRole('button', { name: 'Approve part' }));
    type(within(actions).getByLabelText(/Approve from/), '10+000');
    type(within(actions).getByLabelText(/Approve to/), '10+300');
    type(within(actions).getByLabelText(/Reason for the part not approved/), 'Edge broken');

    const preview = within(actions).getByRole('img');
    expect(preview).toHaveAccessibleName(/Approved 10\+000 to 10\+300 \(300 m\)/);
    expect(
      within(actions).getByText(/Back to contractor as a new revision: 10\+300 to 10\+500/),
    ).toBeInTheDocument();

    fireEvent.click(within(actions).getByRole('button', { name: 'Approve this part' }));
    await screen.findByText(/Part approved/);
    expect(server.calls(`POST ${DETAIL_PATH}/partial-approve`)[0].body).toEqual({
      expectedVersion: 4,
      from: '10+000',
      to: '10+300',
      reason: 'Edge broken',
    });
  });

  it('on 409 STALE_RFI shows the server message and reloads the RFI', async () => {
    const message = 'Already approved by Esha Engineer at 14:02:11 IST. Reload the RFI to see it.';
    let approved = false;
    const server = fakeServer({
      ...signedInAs(USERS.engineer),
      ...REFERENCE,
      [`GET ${DETAIL_PATH}`]: () => ({
        rfi: approved
          ? rfiDetail({ status: 'APPROVED', version: 5, allowedActions: [] })
          : rfiDetail(),
      }),
      [`POST ${DETAIL_PATH}/approve`]: () => {
        approved = true; // the other engineer got there first
        return apiError(409, 'STALE_RFI', message);
      },
    });
    render(<App initialEntries={[`/rfis/${RFI.id}`]} />);
    const actions = await panel();
    fireEvent.click(within(actions).getByRole('button', { name: 'Approve' }));
    fireEvent.click(within(actions).getByRole('button', { name: 'Confirm approval' }));

    const alert = await within(actions).findByRole('alert');
    expect(alert).toHaveTextContent('Someone else acted on this RFI first.');
    expect(alert).toHaveTextContent(message);
    expect(server.calls(`POST ${DETAIL_PATH}/approve`)[0].body).toEqual({ expectedVersion: 4 });
    await waitFor(() => expect(server.calls(`GET ${DETAIL_PATH}`).length).toBeGreaterThan(1));
    expect(await within(actions).findByText(/No actions are available/)).toBeInTheDocument();
    expect(screen.getByText('Version 5', { exact: false })).toBeInTheDocument();
  });

  it('keeps other refusals inside the form, verbatim', async () => {
    openDetail(RFI, {
      [`POST ${DETAIL_PATH}/reject`]: () =>
        apiError(400, 'REASON_REQUIRED', 'A reason is required to reject an RFI.'),
    });
    const actions = await panel();
    fireEvent.click(within(actions).getByRole('button', { name: 'Reject' }));
    type(within(actions).getByLabelText(/Reason for rejection/), 'x');
    fireEvent.click(within(actions).getAllByRole('button', { name: 'Reject' }).at(-1));
    expect(await within(actions).findByRole('alert')).toHaveTextContent(
      'A reason is required to reject an RFI.',
    );
  });
});

describe('raise RFI form', () => {
  const created = rfiDetail({
    status: 'DRAFT',
    version: 0,
    number: 'PKG-1/GSB/0003/R0',
    range: { start: 10500, end: 10700 },
    chainage: { from: '10+500', to: '10+700' },
    lengthM: 200,
    allowedActions: ['edit', 'submit'],
  });

  const openForm = (extra) => {
    const server = fakeServer({ ...signedInAs(USERS.contractor), ...REFERENCE, ...extra });
    render(<App initialEntries={['/rfis/new']} />);
    return server;
  };

  it('validates chainage format live, previews the length, and blocks an incomplete form', async () => {
    const server = openForm({});
    await screen.findByRole('heading', { name: 'Raise RFI' });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByText('Choose a layer.')).toBeInTheDocument();
    expect(server.calls('POST /api/v1/rfis')).toHaveLength(0);

    type(screen.getByLabelText(/^From/), '10+5');
    expect(screen.getByText(/"10\+5" is not a valid chainage/)).toBeInTheDocument();
    type(screen.getByLabelText(/^From/), '10+500');
    type(screen.getByLabelText(/^To/), '10+400');
    expect(screen.getByText(/"to" must be after "from"/)).toBeInTheDocument();
    type(screen.getByLabelText(/^To/), '10+700');
    expect(screen.getByTestId('length-preview')).toHaveTextContent('Length: 200 m');
  });

  it('creates then submits, and shows the server refusal verbatim when submit fails', async () => {
    const refusal = 'GSB not approved on 10+500 to 10+700';
    const server = openForm({
      'POST /api/v1/rfis': () => reply(201, { rfi: created }),
      [`POST /api/v1/rfis/${created.id}/submit`]: () =>
        apiError(422, 'LAYER_NOT_CERTIFIED', refusal),
    });
    await screen.findByRole('heading', { name: 'Raise RFI' });
    await screen.findByRole('option', { name: 'GSB' });
    fireEvent.change(screen.getByLabelText(/^Layer/), { target: { value: '3' } });
    type(screen.getByLabelText(/^From/), '10+500');
    type(screen.getByLabelText(/^To/), '10+700');
    type(screen.getByLabelText(/^Description/), 'GSB done');
    fireEvent.click(screen.getByRole('button', { name: 'Save & submit' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(refusal);
    expect(alert).toHaveTextContent('Draft PKG-1/GSB/0003/R0 was saved but could not be submitted');
    expect(server.calls('POST /api/v1/rfis')[0].body).toEqual({
      packageId: 1,
      layerId: 3,
      from: '10+500',
      to: '10+700',
      description: 'GSB done',
    });
    expect(server.calls(`POST /api/v1/rfis/${created.id}/submit`)[0].body).toEqual({
      expectedVersion: 0,
    });
    expect(screen.getByRole('link', { name: `Open draft ${created.number}` })).toBeInTheDocument();
  });

  it('shows a 422 from create verbatim and stays on the form', async () => {
    openForm({
      'POST /api/v1/rfis': () =>
        apiError(422, 'RANGE_OUTSIDE_PACKAGE', 'The range 19+900 to 20+100 is outside PKG-1.'),
    });
    await screen.findByRole('option', { name: 'GSB' });
    fireEvent.change(screen.getByLabelText(/^Layer/), { target: { value: '3' } });
    type(screen.getByLabelText(/^From/), '19+900');
    type(screen.getByLabelText(/^To/), '20+100');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The range 19+900 to 20+100 is outside PKG-1.',
    );
    expect(screen.getByRole('heading', { name: 'Raise RFI' })).toBeInTheDocument();
  });
});
