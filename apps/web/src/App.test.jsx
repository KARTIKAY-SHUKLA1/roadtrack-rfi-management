import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import App from './App.jsx';

function mockFetch(impl) {
  vi.stubGlobal('fetch', vi.fn(impl));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('App shell', () => {
  it('renders the product name and the layers from top (BC) to bottom (Embankment)', () => {
    mockFetch(() => new Promise(() => {})); // never resolves: stays "checking"
    render(<App />);
    expect(screen.getByRole('heading', { name: 'RoadTrack' })).toBeInTheDocument();
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['BC', 'DBM', 'WMM', 'GSB', 'Subgrade', 'Embankment']);
    expect(screen.getByRole('status')).toHaveTextContent('Checking system status');
  });

  it('calls the shared health endpoint and shows a healthy status', async () => {
    mockFetch(async () => ({
      ok: true,
      json: async () => ({ status: 'ok', db: 'ok', version: '0.1.0' }),
    }));
    render(<App />);
    expect(await screen.findByText('All systems operational')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('v0.1.0');
    expect(fetch).toHaveBeenCalledWith('/api/v1/health', expect.any(Object));
  });

  it('shows a degraded status when the API reports the database down', async () => {
    mockFetch(async () => ({
      ok: false,
      json: async () => ({ status: 'degraded', db: 'error', version: '0.1.0' }),
    }));
    render(<App />);
    expect(await screen.findByText('Database unavailable')).toBeInTheDocument();
  });

  it('shows the API as unreachable when the request fails', async () => {
    mockFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    render(<App />);
    expect(await screen.findByText('API unreachable')).toBeInTheDocument();
  });
});
