import { describe, expect, it } from 'vitest';
import manifest from '../../package.json';

// Guards DEC-19: Vitest must run the web tests against the jsdom version this
// workspace declares. Vitest loads `jsdom` from wherever it is installed, so a
// stray copy elsewhere in the tree (as happened with a stale lockfile entry)
// silently replaces the pinned one. jsdom reports its own version in the
// user agent, which makes the check exact.
describe('test environment', () => {
  it('runs on the jsdom version declared in apps/web/package.json', () => {
    const declared = manifest.devDependencies.jsdom;
    expect(declared).toMatch(/^\d+\.\d+\.\d+$/); // an exact pin, not a range
    expect(navigator.userAgent).toContain(`jsdom/${declared}`);
  });
});
