import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import App from './App.jsx';
import { REFERENCE, USERS, apiError, fakeServer, signedInAs } from './test/fakeServer.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const statusBadge = () => screen.getByRole('status', { name: 'System status' });
const emptyList = { 'GET /api/v1/rfis': () => ({ rfis: [], truncated: false }) };

describe('App shell: health badge', () => {
  it('shows "checking" while the health endpoint has not answered', async () => {
    fakeServer({ 'GET /api/v1/health': () => new Promise(() => {}) });
    render(<App initialEntries={['/login']} />);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(statusBadge()).toHaveTextContent('Checking system status');
  });

  it('calls the shared health endpoint and shows a healthy status', async () => {
    const server = fakeServer();
    render(<App initialEntries={['/login']} />);
    expect(await screen.findByText('All systems operational')).toBeInTheDocument();
    expect(statusBadge()).toHaveTextContent('v0.1.0');
    expect(server.fetch).toHaveBeenCalledWith('/api/v1/health', expect.any(Object));
  });

  it('shows a degraded status when the API reports the database down', async () => {
    fakeServer({
      'GET /api/v1/health': () => [503, { status: 'degraded', db: 'error', version: '0.1.0' }],
    });
    render(<App initialEntries={['/login']} />);
    expect(await screen.findByText('Database unavailable')).toBeInTheDocument();
  });

  it('shows the API as unreachable when the request fails', async () => {
    fakeServer({
      'GET /api/v1/health': () => {
        throw new TypeError('Failed to fetch');
      },
    });
    render(<App initialEntries={['/login']} />);
    expect(await screen.findByText('API unreachable')).toBeInTheDocument();
  });

  it('keeps the health badge in the footer of signed-in pages', async () => {
    fakeServer({ ...signedInAs(USERS.engineer), ...REFERENCE, ...emptyList });
    render(<App initialEntries={['/rfis']} />);
    const footer = await screen.findByRole('contentinfo');
    expect(await within(footer).findByText('All systems operational')).toBeInTheDocument();
  });
});

describe('auth guard and sign-in', () => {
  it('sends a signed-out user to sign-in, then back to the page they asked for', async () => {
    const server = fakeServer({
      ...REFERENCE,
      ...emptyList,
      'POST /api/v1/auth/login': () => ({
        user: USERS.engineer,
        csrfToken: 'csrf-session',
        expiresAt: '2026-12-03T00:00:00Z',
      }),
    });
    render(<App initialEntries={['/rfis?status=APPROVED']} />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: 'engineer1@roadtrack.local' },
    });
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: 'correct horse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'RFIs' })).toBeInTheDocument();
    expect(screen.getByText('Esha Engineer')).toBeInTheDocument();
    expect(screen.getByText('Engineer')).toBeInTheDocument();
    const [login] = server.calls('POST /api/v1/auth/login');
    expect(login.body).toEqual({ email: 'engineer1@roadtrack.local', password: 'correct horse' });
    expect(login.init.headers['X-CSRF-Token']).toBe('csrf-anon');
    // the original query survived the detour through sign-in
    await screen.findByText('No RFIs match these filters');
    expect(server.calls('GET /api/v1/rfis').at(-1).url).toBe('/api/v1/rfis?status=APPROVED');
  });

  it('shows the server message verbatim when sign-in fails', async () => {
    fakeServer({
      'POST /api/v1/auth/login': () =>
        apiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.'),
    });
    render(<App initialEntries={['/login']} />);
    fireEvent.change(await screen.findByLabelText(/Email/), { target: { value: 'x@y.z' } });
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
  });

  it('returns to sign-in when any request answers 401 (session ended)', async () => {
    fakeServer({
      ...signedInAs(USERS.engineer),
      ...REFERENCE,
      'GET /api/v1/rfis': () => apiError(401, 'UNAUTHENTICATED', 'Your session has ended.'),
    });
    render(<App initialEntries={['/rfis']} />);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('signs out and returns to the sign-in page', async () => {
    const server = fakeServer({ ...signedInAs(USERS.engineer), ...REFERENCE, ...emptyList });
    render(<App initialEntries={['/rfis']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(server.calls('POST /api/v1/auth/logout')).toHaveLength(1);
  });
});

describe('admin area access', () => {
  it('hides the Admin navigation from non-admins and refuses the direct URL', async () => {
    fakeServer({ ...signedInAs(USERS.contractor), ...REFERENCE, ...emptyList });
    render(<App initialEntries={['/admin/users']} />);
    expect(await screen.findByRole('heading', { name: 'Not authorised' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'RFIs' })).toBeInTheDocument();
  });

  it('shows the Admin navigation to admins', async () => {
    fakeServer({
      ...signedInAs(USERS.admin),
      ...REFERENCE,
      ...emptyList,
    });
    render(<App initialEntries={['/rfis']} />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Admin' })).toHaveAttribute('href', '/admin');
  });
});
