// Code shared by the API and the web app.
// Enums and validation schemas are added in later steps.

export {
  PACKAGE_LENGTH_M,
  MAX_CHAINAGE_M,
  ChainageError,
  parseChainage,
  formatChainage,
  formatRange,
} from './chainage.js';

export {
  IntervalError,
  makeRange,
  isRange,
  rangeLength,
  normalize,
  union,
  intersect,
  subtract,
  totalLength,
  overlaps,
  contains,
} from './intervals.js';

/** Base path of every API route. The web app proxies this path to the API. */
export const API_PREFIX = '/api/v1';

/** Health endpoint, relative to the server root. */
export const HEALTH_PATH = `${API_PREFIX}/health`;
