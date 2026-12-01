// Contract: chainageString turns a ChainageError into a validation issue, but
// any OTHER error from the parser is a bug and must not be disguised as a
// user-facing validation message. The parser never throws anything else in
// practice, so it is replaced here with one that does.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/chainage.js', async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    parseChainage: () => {
      throw new TypeError('unexpected parser failure');
    },
  };
});

const { chainageString } = await import('../src/schemas.js');

describe('chainageString with an unexpected parser error', () => {
  it('re-throws it instead of reporting a validation issue', () => {
    expect(() => chainageString.safeParse('10+500')).toThrow(
      new TypeError('unexpected parser failure'),
    );
  });
});
