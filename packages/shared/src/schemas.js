// Zod schemas for domain inputs shared by the web app (form validation) and
// the API (request validation). Each schema validates AND converts: the
// output is a domain value (integer metres, frozen ranges), so code behind a
// schema never sees raw text or invalid ranges.
//
// Object schemas are .strict(): unknown keys are rejected rather than
// silently passed through (no mass assignment, ARCHITECTURE §15).
// Range rules mirror makeRange exactly; a property test keeps them in sync.

import { z } from 'zod';
import { ChainageError, MAX_CHAINAGE_M, parseChainage } from './chainage.js';
import { makeRange } from './intervals.js';
import { RFI_STATUS, ROLES } from './enums.js';

/**
 * Chainage text such as "10+500" -> 10500 (metres).
 * Rules are those of parseChainage (decision D5).
 */
export const chainageString = z
  .string({ error: 'Chainage must be text in km+mmm form' })
  .transform((text, ctx) => {
    try {
      return parseChainage(text);
    } catch (err) {
      if (!(err instanceof ChainageError)) throw err;
      ctx.issues.push({ code: 'custom', message: err.message, input: text });
      return z.NEVER;
    }
  });

const metres = (name) =>
  z
    .number({ error: `${name} must be a number of metres` })
    .int({ error: `${name} must be a whole number of metres` })
    .min(0, { error: `${name} cannot be negative` })
    .max(MAX_CHAINAGE_M, { error: `${name} cannot exceed ${MAX_CHAINAGE_M} metres (999+999)` });

/**
 * A half-open range in metres, { start, end } -> frozen range.
 * Used for API bodies that carry numeric ranges (e.g. a partial approval).
 */
export const rangeSchema = z
  .object({ start: metres('start'), end: metres('end') })
  .strict()
  .refine(({ start, end }) => start < end, {
    error: 'end must be after start (minimum length 1 m)',
    path: ['end'],
  })
  .transform(({ start, end }) => makeRange(start, end));

/**
 * A range entered as chainage text, { from: "10+000", to: "10+500" } -> frozen
 * range [10000, 10500). Used by forms and query strings (e.g. ?from=&to=).
 */
export const chainageRangeInput = z
  .object({ from: chainageString, to: chainageString })
  .strict()
  .refine(({ from, to }) => from < to, {
    error: '"to" must be after "from" (minimum length 1 m)',
    path: ['to'],
  })
  .transform(({ from, to }) => makeRange(from, to));

/** A user role, e.g. for user administration (M3). */
export const roleSchema = z.enum(Object.values(ROLES), {
  error: `Role must be one of: ${Object.values(ROLES).join(', ')}`,
});

/** An RFI status, e.g. for the ?status= filter on RFI lists (M4). */
export const rfiStatusSchema = z.enum(Object.values(RFI_STATUS), {
  error: `Status must be one of: ${Object.values(RFI_STATUS).join(', ')}`,
});
