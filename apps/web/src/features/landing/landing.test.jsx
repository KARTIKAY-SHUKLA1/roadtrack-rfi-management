import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import App from '../../App.jsx';
import { REFERENCE, USERS, apiError, fakeServer, signedInAs } from '../../test/fakeServer.js';
import {
  DEMO_ACCOUNTS,
  LIVE_DEMO_PASSWORD,
  LOCAL_DEMO_PASSWORD,
  demoPassword,
} from '../auth/demoAccounts.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const signedOut = { 'GET /api/v1/auth/me': () => apiError(401, 'UNAUTHENTICATED', 'Sign in') };

describe('public landing page', () => {
  it('introduces RoadTrack to signed-out visitors, with sign-in and demo access', async () => {
    fakeServer(signedOut);
    render(<App initialEntries={['/']} />);
    expect(
      await screen.findByRole('heading', { level: 1, name: /road progress you can certify/i }),
    ).toBeInTheDocument();
    for (const name of [/six layers|built bottom to top/i, /state machine/i, /progress drops/i]) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('list', { name: 'Road layers, top to bottom' }).children).toHaveLength(
      6,
    );
    expect(screen.getAllByRole('link', { name: /sign in/i })[0]).toHaveAttribute('href', '/login');
    const demo = screen.getByRole('region', { name: /try every role/i });
    for (const account of DEMO_ACCOUNTS) {
      expect(within(demo).getByText(account.email)).toBeInTheDocument();
    }
    expect(within(demo).getByText(LOCAL_DEMO_PASSWORD)).toBeInTheDocument(); // jsdom runs on localhost
  });

  it('renders before the session check answers (a sleeping API never blocks it)', async () => {
    fakeServer({ 'GET /api/v1/auth/me': () => new Promise(() => {}) });
    render(<App initialEntries={['/']} />);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(/certify/i);
  });

  it('sends signed-in users on to their home page', async () => {
    fakeServer({
      ...signedInAs(USERS.engineer),
      ...REFERENCE,
      'GET /api/v1/rfis': () => ({ rfis: [], truncated: false }),
    });
    render(<App initialEntries={['/']} />);
    expect(await screen.findByRole('heading', { name: 'RFIs' })).toBeInTheDocument();
  });

  it('"Sign in as" a demo account opens sign-in with its email and the demo password filled in', async () => {
    fakeServer(signedOut);
    render(<App initialEntries={['/']} />);
    fireEvent.click(
      await screen.findByRole('link', { name: /sign in as prakash \(project manager\)/i }),
    );
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Email/)).toHaveValue('pm@roadtrack.local');
    expect(screen.getByLabelText(/^Password/)).toHaveValue(LOCAL_DEMO_PASSWORD);
  });
});

describe('sign-in page demo accounts', () => {
  it('fills email and password from a demo account button', async () => {
    fakeServer(signedOut);
    render(<App initialEntries={['/login']} />);
    const panel = await screen.findByRole('region', { name: 'Demo accounts' });
    fireEvent.click(within(panel).getByRole('button', { name: /Engineer \(PKG-2\)/ }));
    expect(screen.getByLabelText(/^Email/)).toHaveValue('engineer3@roadtrack.local');
    expect(screen.getByLabelText(/^Password/)).toHaveValue(LOCAL_DEMO_PASSWORD);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('uses the development password locally and the live one when deployed', () => {
    expect(demoPassword('localhost')).toBe(LOCAL_DEMO_PASSWORD);
    expect(demoPassword('127.0.0.1')).toBe(LOCAL_DEMO_PASSWORD);
    expect(demoPassword('roadtrack-rfi-management.vercel.app')).toBe(LIVE_DEMO_PASSWORD);
  });
});
