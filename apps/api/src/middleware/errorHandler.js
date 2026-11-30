import { AppError } from '../lib/errors.js';

/**
 * Converts every error into the standard envelope
 * { error: { code, message, details? } }. Unexpected errors are logged in
 * full but reported to the client without internals (no stack traces).
 */
export function errorHandler({ logger }) {
  // Express recognises error middleware by its four parameters.
  return (err, req, res, _next) => {
    let status = 500;
    let body = { code: 'INTERNAL', message: 'An unexpected error occurred.' };

    if (err instanceof AppError) {
      status = err.status;
      body = { code: err.code, message: err.message };
      if (err.details !== undefined) body.details = err.details;
    } else if (err?.type === 'entity.parse.failed') {
      status = 400;
      body = { code: 'INVALID_JSON', message: 'Request body is not valid JSON.' };
    } else if (err?.type === 'entity.too.large') {
      status = 413;
      body = { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' };
    }

    if (status >= 500) {
      logger.error({ err, requestId: req.id }, 'unhandled error');
    }
    res.status(status).json({ error: body });
  };
}
