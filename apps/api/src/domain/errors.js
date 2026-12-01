// Error representations of the pure domain.
//
// - DomainError is THROWN when an operation cannot proceed at all
//   (e.g. a disallowed state transition, an invalid layer configuration).
// - violation() BUILDS a value that business rules RETURN, so that every
//   rule can run and the user sees all problems at once.
//
// Both only accept codes from the shared ERROR_CODES list: a misspelt code is
// a programming error and fails immediately. Neither knows about HTTP; the
// mapping from code to HTTP status is added with the first API that uses
// them (M4), keeping the domain independent of the transport.

import { ERROR_CODES } from '@roadtrack/shared';

const KNOWN_CODES = new Set(Object.values(ERROR_CODES));

function assertCodeAndMessage(code, message) {
  if (!KNOWN_CODES.has(code)) {
    throw new TypeError(`Unknown domain error code: ${String(code)}`);
  }
  if (typeof message !== 'string' || message.trim() === '') {
    throw new TypeError('A domain error needs a non-empty message');
  }
}

/** A failure of a domain operation, carrying a shared error code. */
export class DomainError extends Error {
  /**
   * @param {string} code one of ERROR_CODES
   * @param {string} message human-readable explanation
   * @param {unknown} [details] structured data for clients (e.g. missing stretches)
   */
  constructor(code, message, details) {
    assertCodeAndMessage(code, message);
    super(message);
    this.name = 'DomainError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/**
 * Creates a frozen rule violation.
 * @param {string} code one of ERROR_CODES
 * @param {string} message human-readable explanation
 * @param {unknown} [details]
 * @returns {import('./types.js').Violation}
 */
export function violation(code, message, details) {
  assertCodeAndMessage(code, message);
  return Object.freeze(details === undefined ? { code, message } : { code, message, details });
}
