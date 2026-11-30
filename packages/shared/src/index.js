// Shared constants used by both the API and the web app.
// Chainage utilities and validation schemas are added in later milestones.

/** Base path of every API route. The web app proxies this path to the API. */
export const API_PREFIX = '/api/v1';

/** Health endpoint, relative to the server root. */
export const HEALTH_PATH = `${API_PREFIX}/health`;
