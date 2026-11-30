/**
 * An error that is safe to show to API clients. Anything that is not an
 * AppError is treated as an internal error and its details are hidden.
 */
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
