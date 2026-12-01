import { ERROR_CODES } from '@roadtrack/shared';
import { AppError } from './errors.js';

/**
 * Parses input with a Zod schema (use `.strict()` schemas, so unknown fields
 * are refused: no mass assignment). Throws 400 VALIDATION listing every
 * problem; the input values themselves are never echoed back.
 * @template T
 * @param {import('zod').ZodType<T>} schema
 * @param {unknown} input
 * @returns {T}
 */
export function parseInput(schema, input) {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new AppError(400, ERROR_CODES.VALIDATION, 'The request is not valid.', {
    issues: result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  });
}
