import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../App.jsx';
import {
  REFERENCE,
  USERS,
  apiError,
  fakeServer,
  reply,
  signedInAs,
} from '../../test/fakeServer.js';
import { PLANS, PROGRESS_FULL, PVA, STUCK } from '../../test/m9Fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const REPORTS = {
  'GET /api/v1/packages/1/progress': () => PROGRESS_FULL,
  'GET /api/v1/packages/1/planned-vs-actual': () => PVA,
  'GET /api/v1/packages/1/stuck': () => STUCK,
  'GET /api/v1/packages/1/plans': () => PLANS,
};

const openDashboard = (user, extra = {}, path = '/dashboard') => {
  const server = fakeServer({ ...signedInAs(user), ...REFERENCE, ...REPORTS, ...extra });
  render(<App initialEntries={[path]} />);
  return server;
};

describe('dashboard', () => {
  it('is the landing page of project managers', async () => {
    openDashboard(USERS.pm, {}, '/');
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Audit' })).toHaveAttribute('href', '/audit');
  });

  it('renders km cards (certified = km done, at risk flagged) and days-behind badges', async () => {
    openDashboard(USERS.pm);
    const wmm = await screen.findByTestId('km-card-WMM');
    expect(within(wmm).getByText('3.15 km')).toBeInTheDocument();
    expect(within(wmm).getByText('⚠ At risk')).toBeInTheDocument();
    expect(within(wmm).getByText('0.25 km')).toBeInTheDocument();
    expect(within(screen.getByTestId('km-card-GSB')).queryByText('⚠ At risk')).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent('0.25 km approved but at risk on WMM');

    expect(await screen.findByText('3 days behind')).toBeInTheDocument();
    expect(screen.getByText('On plan')).toBeInTheDocument();
    expect(screen.getAllByText('No plan')).toHaveLength(4);
    expect(screen.getByTestId('pva-chart-GSB')).toHaveAccessibleName(
      /GSB: planned 6.4 km to date, actual 6.2 km, 3 days behind/,
    );
    expect(screen.getByText('Plan version 2')).toBeInTheDocument();

    // bottlenecks with links
    expect(await screen.findByRole('link', { name: 'PKG-1/WMM/0004/R0' })).toHaveAttribute(
      'href',
      '/rfis/22222222-2222-4222-8222-222222222222',
    );
    expect(screen.getByText('100 h')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View RFIs' })).toHaveAttribute(
      'href',
      '/rfis?packageId=1&layerId=2&from=14%2B000&to=15%2B000',
    );
  });

  it('refetches every read with asOf when a past date is chosen', async () => {
    const server = openDashboard(USERS.pm);
    await screen.findByTestId('km-card-WMM');
    expect(server.calls('GET /api/v1/packages/1/progress')[0].url).toBe(
      '/api/v1/packages/1/progress',
    );
    fireEvent.change(screen.getByLabelText(/As of date/), { target: { value: '2025-11-15' } });

    const expected = '?asOf=2025-11-15T23%3A59%3A59%2B05%3A30';
    for (const kind of ['progress', 'planned-vs-actual', 'stuck']) {
      await waitFor(() =>
        expect(server.calls(`GET /api/v1/packages/1/${kind}`).at(-1).url).toBe(
          `/api/v1/packages/1/${kind}${expected}`,
        ),
      );
    }
    expect(screen.getByText(/History replay: figures as they stood at/)).toBeInTheDocument();
  });

  it('uploads a plan as layer/month/km entries and shows a 400 issue verbatim', async () => {
    let attempt = 0;
    const server = openDashboard(USERS.pm, {
      'POST /api/v1/packages/1/plans': () => {
        attempt += 1;
        if (attempt === 1) {
          return apiError(400, 'VALIDATION', 'The plan is not valid.', {
            issues: [{ path: 'entries.1', message: 'GSB 2026-12 appears twice' }],
          });
        }
        return reply(201, { ...PLANS, active: { ...PLANS.active, version: 3 } });
      },
    });
    const form = await screen.findByRole('form', { name: 'Upload a new plan' });
    await within(form).findByRole('option', { name: 'GSB' });
    expect(screen.getByText(/Active plan:/)).toHaveTextContent('version 2');

    fireEvent.change(within(form).getByLabelText('Layer, row 1'), { target: { value: 'GSB' } });
    fireEvent.change(within(form).getByLabelText('Month, row 1'), { target: { value: '2026-12' } });
    fireEvent.change(within(form).getByLabelText('Planned km, row 1'), {
      target: { value: '1.5' },
    });
    fireEvent.change(within(form).getByLabelText(/CSV/), {
      target: { value: 'GSB,2026-12,2\nnonsense line' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Add these rows' }));
    expect(within(form).getByText(/Line 2: "nonsense line"/)).toBeInTheDocument();
    fireEvent.click(within(form).getByRole('button', { name: /Upload plan \(2 entries\)/ }));

    const alert = await within(form).findByText('The plan was not accepted');
    expect(alert.closest('[role="alert"]')).toHaveTextContent('GSB 2026-12 appears twice');
    expect(server.calls('POST /api/v1/packages/1/plans')[0].body).toEqual({
      entries: [
        { layer: 'GSB', month: '2026-12', plannedKm: 1.5 },
        { layer: 'GSB', month: '2026-12', plannedKm: 2 },
      ],
    });

    fireEvent.click(within(form).getByRole('button', { name: 'Remove row 2' }));
    fireEvent.click(within(form).getByRole('button', { name: /Upload plan \(1 entry\)/ }));
    expect(
      await within(form).findByText('Plan version 3 uploaded and now active.'),
    ).toBeInTheDocument();
    expect(server.calls('POST /api/v1/packages/1/plans')[1].body.entries).toEqual([
      { layer: 'GSB', month: '2026-12', plannedKm: 1.5 },
    ]);
  });

  it('offers the plan upload to project managers only', async () => {
    openDashboard(USERS.engineer);
    await screen.findByTestId('km-card-WMM');
    expect(screen.queryByRole('form', { name: 'Upload a new plan' })).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Audit' })).toBeNull();
  });
});
