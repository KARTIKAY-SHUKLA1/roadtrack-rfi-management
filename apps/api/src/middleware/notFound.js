import { AppError } from '../lib/errors.js';

export function notFound() {
  return (req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`));
  };
}
