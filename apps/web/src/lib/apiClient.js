// API client for the SPA (ARCHITECTURE §15 CSRF, §16 error format).
//
// - The session JWT lives in an HttpOnly cookie: JavaScript never sees it.
// - The CSRF token comes from the JSON body of GET /auth/csrf (and of login
//   and logout, which rotate it). It is kept in memory only and sent as
//   X-CSRF-Token on every write, with a JSON body.
// - If the server says the token is out of date (403 CSRF_TOKEN_INVALID), a
//   fresh one is fetched and the write is retried once.
// The M8 screens use this module as their only transport (via ApiContext).
// Query values must be URL-encoded by the caller (see lib/query.js).
import { API_PREFIX, ERROR_CODES } from '@roadtrack/shared';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * @param {{ fetch?: typeof fetch, base?: string }} [options]
 */
export function createApiClient({
  fetch: fetchImpl = (...a) => fetch(...a),
  base = API_PREFIX,
} = {}) {
  let csrfToken = null;

  async function send(method, path, body) {
    const write = WRITE_METHODS.has(method);
    const headers = { Accept: 'application/json' };
    if (write) {
      headers['Content-Type'] = 'application/json';
      headers['X-CSRF-Token'] = csrfToken ?? '';
    }
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: write ? JSON.stringify(body ?? {}) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (typeof data?.csrfToken === 'string') csrfToken = data.csrfToken;
    return { res, data };
  }

  async function refreshCsrf() {
    const { res, data } = await send('GET', '/auth/csrf');
    if (!res.ok || typeof data.csrfToken !== 'string') {
      throw new ApiError(
        res.status,
        data?.error?.code ?? ERROR_CODES.INTERNAL,
        'Could not obtain a security token.',
      );
    }
    return csrfToken;
  }

  async function request(method, path, body) {
    const write = WRITE_METHODS.has(method);
    if (write && csrfToken === null) await refreshCsrf();
    let { res, data } = await send(method, path, body);
    if (write && res.status === 403 && data?.error?.code === ERROR_CODES.CSRF_TOKEN_INVALID) {
      await refreshCsrf();
      ({ res, data } = await send(method, path, body));
    }
    if (!res.ok) {
      const error = data?.error ?? {};
      throw new ApiError(
        res.status,
        error.code ?? ERROR_CODES.INTERNAL,
        error.message ?? `Request failed (${res.status})`,
        error.details,
      );
    }
    return data;
  }

  return {
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body),
    patch: (path, body) => request('PATCH', path, body),
    put: (path, body) => request('PUT', path, body),
    /** Signs in; the session cookie is set by the server. Returns the user. */
    login: async (email, password) =>
      (await request('POST', '/auth/login', { email, password })).user,
    /** Ends every session of the current user. */
    logout: () => request('POST', '/auth/logout', {}),
    /** The signed-in user, or null when signed out. */
    me: async () => {
      try {
        return (await request('GET', '/auth/me')).user;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
  };
}
