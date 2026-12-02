import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from './apiClient.js';

const json = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => body,
});

/** A fake server: each call is answered by the next handler. */
function fakeFetch(...responses) {
  const fn = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error('unexpected request');
    return next;
  });
  return fn;
}

describe('createApiClient', () => {
  it('fetches a CSRF token before the first write and sends it with a JSON body', async () => {
    const fetch = fakeFetch(
      json(200, { csrfToken: 'v1.anon' }),
      json(200, { user: { email: 'a@x' }, csrfToken: 'v1.session' }),
    );
    const api = createApiClient({ fetch });
    const user = await api.login('a@x', 'pw');
    expect(user).toEqual({ email: 'a@x' });
    expect(fetch.mock.calls[0][0]).toBe('/api/v1/auth/csrf');
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe('/api/v1/auth/login');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(init.headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-CSRF-Token': 'v1.anon',
    });
    expect(JSON.parse(init.body)).toEqual({ email: 'a@x', password: 'pw' });
  });

  it('uses the rotated token from login for later writes', async () => {
    const fetch = fakeFetch(
      json(200, { csrfToken: 'v1.anon' }),
      json(200, { user: {}, csrfToken: 'v1.session' }),
      json(200, { csrfToken: 'v1.anon2' }),
    );
    const api = createApiClient({ fetch });
    await api.login('a@x', 'pw');
    await api.logout();
    expect(fetch.mock.calls[2][1].headers['X-CSRF-Token']).toBe('v1.session');
  });

  it('refreshes an out-of-date token once and retries the write', async () => {
    const fetch = fakeFetch(
      json(200, { csrfToken: 'v1.old' }),
      json(403, { error: { code: 'CSRF_TOKEN_INVALID', message: 'stale' } }),
      json(200, { csrfToken: 'v1.new' }),
      json(200, { ok: true }),
    );
    const api = createApiClient({ fetch });
    expect(await api.post('/things', { a: 1 })).toEqual({ ok: true });
    expect(fetch.mock.calls[3][1].headers['X-CSRF-Token']).toBe('v1.new');
  });

  it('does not retry other 403 errors', async () => {
    const fetch = fakeFetch(
      json(200, { csrfToken: 'v1.t' }),
      json(403, { error: { code: 'ORIGIN_NOT_ALLOWED', message: 'no' } }),
    );
    const api = createApiClient({ fetch });
    await expect(api.post('/things', {})).rejects.toMatchObject({
      status: 403,
      code: 'ORIGIN_NOT_ALLOWED',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('turns error envelopes into ApiError with status, code, message and details', async () => {
    const fetch = fakeFetch(
      json(200, { csrfToken: 'v1.t' }),
      json(401, { error: { code: 'INVALID_CREDENTIALS', message: 'wrong', details: { x: 1 } } }),
    );
    const api = createApiClient({ fetch });
    const err = await api.login('a@x', 'bad').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'wrong',
      details: { x: 1 },
    });
  });

  it('me() returns the user, or null when signed out', async () => {
    const api = createApiClient({
      fetch: fakeFetch(
        json(200, { user: { id: 'u1' } }),
        json(401, { error: { code: 'UNAUTHENTICATED', message: 'x' } }),
      ),
    });
    expect(await api.me()).toEqual({ id: 'u1' });
    expect(await api.me()).toBeNull();
  });

  it('me() rethrows errors other than 401, and GETs send no CSRF header', async () => {
    const fetch = fakeFetch(json(500, { error: { code: 'INTERNAL', message: 'x' } }));
    const api = createApiClient({ fetch });
    await expect(api.me()).rejects.toMatchObject({ status: 500 });
    expect(fetch.mock.calls[0][1].headers['X-CSRF-Token']).toBeUndefined();
    expect(fetch.mock.calls[0][1].body).toBeUndefined();
  });

  it('fails clearly when no CSRF token can be obtained', async () => {
    const api = createApiClient({ fetch: fakeFetch(json(503, {})) });
    await expect(api.post('/x', {})).rejects.toMatchObject({ status: 503 });
  });

  it('handles a response without a JSON body', async () => {
    const fetch = vi.fn(async () => ({
      status: 502,
      ok: false,
      json: async () => {
        throw new Error('html');
      },
    }));
    const api = createApiClient({ fetch });
    await expect(api.get('/x')).rejects.toMatchObject({
      status: 502,
      code: 'INTERNAL',
      message: 'Request failed (502)',
    });
  });
  it('sends PATCH and PUT as CSRF-protected JSON writes', async () => {
    const fetch = fakeFetch(
      json(200, { csrfToken: 'v1.t' }),
      json(200, { rfi: { id: 'r1' } }),
      json(200, { layers: [] }),
    );
    const api = createApiClient({ fetch });
    expect(await api.patch('/rfis/r1', { expectedVersion: 1 })).toEqual({ rfi: { id: 'r1' } });
    expect(await api.put('/admin/layers/order', { layerIds: [1] })).toEqual({ layers: [] });
    expect(fetch.mock.calls[1][1]).toMatchObject({ method: 'PATCH' });
    expect(fetch.mock.calls[2][1]).toMatchObject({ method: 'PUT' });
    expect(fetch.mock.calls[2][1].headers['X-CSRF-Token']).toBe('v1.t');
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ layerIds: [1] });
  });
});
