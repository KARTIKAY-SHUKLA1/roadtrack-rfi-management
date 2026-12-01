// parseInput (src/lib/validate.js): strict Zod parsing, 400 VALIDATION
// listing every problem, never echoing input values.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError } from '../../../src/lib/errors.js';
import { parseInput } from '../../../src/lib/validate.js';

const schema = z
  .object({ email: z.string().trim().toLowerCase().pipe(z.email()), age: z.number().int() })
  .strict();

function failure(input) {
  try {
    parseInput(schema, input);
  } catch (err) {
    return err;
  }
  throw new Error('expected parseInput to throw');
}

describe('parseInput', () => {
  it('returns the parsed (transformed) data', () => {
    expect(parseInput(schema, { email: '  A@B.Test ', age: 3 })).toEqual({
      email: 'a@b.test',
      age: 3,
    });
  });

  it('throws a 400 VALIDATION AppError listing every issue with its path', () => {
    const err = failure({ email: 'nope', age: 'x' });
    expect(err).toBeInstanceOf(AppError);
    expect(err.status).toBe(400);
    expect(err.code).toBe('VALIDATION');
    expect(err.message).toBe('The request is not valid.');
    expect(err.details.issues.map((i) => i.path).sort()).toEqual(['age', 'email']);
    for (const issue of err.details.issues) expect(typeof issue.message).toBe('string');
  });

  it('refuses unknown fields (no mass assignment)', () => {
    const err = failure({ email: 'a@b.test', age: 1, role: 'ADMIN' });
    expect(err.code).toBe('VALIDATION');
    expect(JSON.stringify(err.details)).toContain('role');
  });

  it('never echoes input values', () => {
    const err = failure({ email: 'secret-value-hunter2', age: 'another-secret-xyz' });
    const text = JSON.stringify({ message: err.message, details: err.details });
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('another-secret-xyz');
  });

  it.each([undefined, null, 'string', 42, []])('rejects a non-object input (%s)', (input) => {
    expect(failure(input).code).toBe('VALIDATION');
  });
});
