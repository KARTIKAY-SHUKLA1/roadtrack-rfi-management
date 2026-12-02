import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../App.jsx';
import { REFERENCE, USERS, apiError, fakeServer, signedInAs } from '../../test/fakeServer.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const LAYERS = [
  { id: 1, code: 'EMBANKMENT', name: 'Embankment', sequence: 1 },
  { id: 2, code: 'SUBGRADE', name: 'Subgrade', sequence: 2 },
  { id: 3, code: 'GSB', name: 'GSB', sequence: 3 },
  { id: 4, code: 'WMM', name: 'WMM', sequence: 4 },
  { id: 5, code: 'DBM', name: 'DBM', sequence: 5 },
  { id: 6, code: 'BC', name: 'BC', sequence: 6 },
];

const openAdmin = (path, handlers) => {
  const server = fakeServer({ ...signedInAs(USERS.admin), ...REFERENCE, ...handlers });
  render(<App initialEntries={[path]} />);
  return server;
};

describe('admin: layer order', () => {
  it('disables reordering and adding, with an explanation, when the order is frozen', async () => {
    const server = openAdmin('/admin/layers', {
      'GET /api/v1/admin/layers': () => ({ layers: LAYERS, frozen: true }),
    });
    expect(await screen.findByTestId('frozen-note')).toHaveTextContent(/frozen because RFIs/);
    const moves = screen.getAllByRole('button', { name: /^Move / });
    expect(moves).toHaveLength(12);
    for (const button of moves) expect(button).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save order' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add layer' })).toBeDisabled();
    expect(screen.getByLabelText(/^Code/)).toBeDisabled();
    expect(server.calls('PUT /api/v1/admin/layers/order')).toHaveLength(0);
  });

  it('shows layers top to bottom and saves a new order bottom..top', async () => {
    const server = openAdmin('/admin/layers', {
      'GET /api/v1/admin/layers': () => ({ layers: LAYERS, frozen: false }),
      'PUT /api/v1/admin/layers/order': (req) => ({
        layers: req.body.layerIds.map((id, i) => ({
          ...LAYERS.find((l) => l.id === id),
          sequence: i + 1,
        })),
      }),
    });
    const order = await screen.findByRole('region', { name: 'Layer order (top to bottom)' });
    const names = within(order)
      .getAllByRole('listitem')
      .map((li) => li.textContent.replace(/[↑↓]/g, ''));
    expect(names[0]).toContain('BC');
    expect(names[5]).toContain('Embankment');
    expect(within(order).getByRole('button', { name: 'Save order' })).toBeDisabled();

    fireEvent.click(within(order).getByRole('button', { name: 'Move WMM down' }));
    fireEvent.click(within(order).getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(server.calls('PUT /api/v1/admin/layers/order')).toHaveLength(1));
    expect(server.calls('PUT /api/v1/admin/layers/order')[0].body).toEqual({
      layerIds: [1, 2, 4, 3, 5, 6],
    });
  });
});

describe('admin: users', () => {
  it('lists users and shows a duplicate-email refusal verbatim', async () => {
    const server = openAdmin('/admin/users', {
      'GET /api/v1/admin/users': () => ({
        users: [
          {
            ...USERS.engineer,
            company: { id: 2, name: 'NHAI', kind: 'CLIENT' },
            isActive: true,
          },
        ],
      }),
      'GET /api/v1/admin/companies': () => ({
        companies: [
          { id: 1, name: 'Rodic Builders', kind: 'CONTRACTOR' },
          { id: 2, name: 'NHAI', kind: 'CLIENT' },
        ],
      }),
      'POST /api/v1/admin/users': () =>
        apiError(409, 'CONFLICT', 'A user with this email already exists.', { field: 'email' }),
    });
    const table = await screen.findByRole('table', { name: 'Users' });
    expect(within(table).getByText('Esha Engineer')).toBeInTheDocument();

    const form = screen.getByRole('region', { name: 'New user' });
    await within(form).findByRole('option', { name: 'Rodic Builders (contractor)' });
    fireEvent.change(within(form).getByLabelText(/^Email/), {
      target: { value: 'engineer1@roadtrack.local' },
    });
    fireEvent.change(within(form).getByLabelText(/^Name/), { target: { value: 'Dup' } });
    fireEvent.change(within(form).getByLabelText(/^Role/), { target: { value: 'ENGINEER' } });
    fireEvent.change(within(form).getByLabelText(/^Company/), { target: { value: '2' } });
    fireEvent.change(within(form).getByLabelText(/^Initial password/), {
      target: { value: 'long-enough-pw' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Create user' }));

    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'A user with this email already exists.',
    );
    expect(server.calls('POST /api/v1/admin/users')[0].body).toEqual({
      email: 'engineer1@roadtrack.local',
      name: 'Dup',
      role: 'ENGINEER',
      companyId: 2,
      password: 'long-enough-pw',
    });
  });
});

describe('admin: dev clock', () => {
  it('explains when the development clock is not available', async () => {
    openAdmin('/admin/clock', {
      'GET /api/v1/admin/clock': () => apiError(404, 'NOT_FOUND', 'Not found.'),
    });
    expect(await screen.findByText(/development clock is not available/)).toBeInTheDocument();
  });
});
