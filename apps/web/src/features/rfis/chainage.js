// Light input validation for chainage fields, using the shared schemas so
// the browser and the API accept exactly the same text. Business rules
// (package bounds, overlaps, lower-layer coverage) stay on the server.
import { chainageRangeInput, chainageString } from '@roadtrack/shared';

/** Format error of one chainage field, or null (empty is not an error here). */
export function chainageError(text) {
  if (text.trim() === '') return null;
  const result = chainageString.safeParse(text);
  return result.success ? null : result.error.issues[0].message;
}

/**
 * Both ends of a range: { range: {start,end} | null, fromError, toError }.
 * toError also covers "to must be after from".
 */
export function checkRange(from, to) {
  const fromError = chainageError(from);
  let toError = chainageError(to);
  let range = null;
  if (!fromError && !toError && from.trim() !== '' && to.trim() !== '') {
    const result = chainageRangeInput.safeParse({ from, to });
    if (result.success) range = { start: result.data.start, end: result.data.end };
    else toError = result.error.issues[0].message;
  }
  return { range, fromError, toError };
}
