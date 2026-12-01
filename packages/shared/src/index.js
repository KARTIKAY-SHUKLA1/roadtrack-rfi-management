// Code shared by the API and the web app.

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

export {
  ROLES,
  RFI_STATUS,
  OPEN_RFI_STATUSES,
  LIVE_RFI_STATUSES,
  RFI_ACTIONS,
  RFI_ORIGIN,
  FLAG_RESOLUTION,
  REVOCATION_SOURCE,
  STRIP_STATUS,
  ERROR_CODES,
} from './enums.js';

export {
  chainageString,
  rangeSchema,
  chainageRangeInput,
  roleSchema,
  rfiStatusSchema,
} from './schemas.js';

/** Base path of every API route. The web app proxies this path to the API. */
export const API_PREFIX = '/api/v1';

/** Health endpoint, relative to the server root. */
export const HEALTH_PATH = `${API_PREFIX}/health`;
