import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../App.jsx';
import { REFERENCE, USERS, fakeServer, signedInAs } from '../../test/fakeServer.js';
import { STRIP } from '../../test/m9Fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const RFI_ON_STRETCH = {
  id: '55555555-5555-4555-8555-555555555555',
  number: 'PKG-1/WMM/0001/R0',
  packageId: 1,
  packageCode: 'PKG-1',
  layer: { id: 4, code: 'WMM', name: 'WMM' },
  serial: 1,
  revision: 0,
  origin: 'NEW',
  status: 'APPROVED',
  range: { start: 10000, end: 10500 },
  chainage: { from: '10+000', to: '10+500' },
  lengthM: 500,
  version: 6,
  updatedAt: '2026-12-01T06:00:00.000Z',
};

const openStrip = (path = '/strip') => {
  const server = fakeServer({
    ...signedInAs(USERS.engineer),
    ...REFERENCE,
    'GET /api/v1/packages/1/strip': () => ({ strip: STRIP }),
    'GET /api/v1/rfis': () => ({ rfis: [RFI_ON_STRETCH], truncated: false }),
  });
  render(<App initialEntries={[path]} />);
  return server;
};

describe('strip view', () => {
  it('draws one row per layer, top layer first, with a segment rect per stretch', async () => {
    openStrip();
    const chart = await screen.findByRole('group', { name: /Strip view of PKG-1/ });
    const rows = within(chart).getAllByRole('group');
    expect(rows.map((g) => g.getAttribute('aria-label'))).toEqual([
      'BC layer',
      'DBM layer',
      'WMM layer',
      'GSB layer',
      'Subgrade layer',
      'Embankment layer',
    ]);
    const gsb = within(rows[3]).getAllByRole('button');
    expect(gsb.map((r) => r.tagName.toLowerCase())).toEqual(['rect', 'rect', 'rect', 'rect']);
    expect(gsb.map((r) => r.getAttribute('data-status'))).toEqual([
      'APPROVED',
      'REVOKED',
      'APPROVED',
      'NOT_STARTED',
    ]);
    expect(gsb[1]).toHaveAttribute('fill', '#7f1d1d');
    // at risk is orange with a hatch texture (never hue alone)
    const atRisk = within(rows[2]).getByRole('button', {
      name: /WMM: At risk, 10\+300 to 10\+400/,
    });
    expect(atRisk.getAttribute('fill')).toMatch(/^url\(#/);
    expect(screen.getByRole('list', { name: 'Legend' })).toHaveTextContent(
      /Revoked.*At risk.*Approved.*Under inspection.*Rejected.*Not started/,
    );
  });

  it('opens the RFIs of a clicked stretch with an encoded query, and by keyboard', async () => {
    const server = openStrip();
    const segment = await screen.findByRole('button', { name: /WMM: At risk, 10\+300 to 10\+400/ });
    fireEvent.mouseEnter(segment);
    expect(screen.getByTestId('strip-hover')).toHaveTextContent(
      'WMM: At risk, 10+300 to 10+400 (100 m)',
    );
    fireEvent.click(segment);

    const panel = await screen.findByRole('region', { name: 'Selected stretch' });
    expect(await within(panel).findByRole('link', { name: RFI_ON_STRETCH.number })).toHaveAttribute(
      'href',
      `/rfis/${RFI_ON_STRETCH.id}`,
    );
    expect(server.calls('GET /api/v1/rfis').at(-1).url).toBe(
      '/api/v1/rfis?packageId=1&layerId=4&from=10%2B300&to=10%2B400',
    );

    const revoked = screen.getByRole('button', { name: /GSB: Revoked, 10\+250 to 10\+300/ });
    fireEvent.keyDown(revoked, { key: 'Enter' });
    await waitFor(() =>
      expect(server.calls('GET /api/v1/rfis').at(-1).url).toBe(
        '/api/v1/rfis?packageId=1&layerId=3&from=10%2B250&to=10%2B300',
      ),
    );
  });

  it('replays history with asOf (IST) and zooms to a chainage window', async () => {
    const server = openStrip('/strip?packageId=1&from=10%2B000&to=11%2B000');
    expect(await screen.findByRole('group', { name: /10\+000 to 11\+000/ })).toBeInTheDocument();
    // outside the window: not drawn
    expect(screen.queryByTestId('seg-GSB-12000')).toBeNull();
    expect(screen.getByTestId('seg-GSB-10250')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^As of \(IST\)/), {
      target: { value: '2026-11-15T10:30' },
    });
    await waitFor(() =>
      expect(server.calls('GET /api/v1/packages/1/strip').at(-1).url).toBe(
        '/api/v1/packages/1/strip?asOf=2026-11-15T10%3A30%3A00%2B05%3A30',
      ),
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Whole package' }));
    expect(await screen.findByRole('group', { name: /0\+000 to 20\+000/ })).toBeInTheDocument();
  });
});
