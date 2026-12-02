import * as matchers from '@testing-library/jest-dom/matchers';
import { afterEach, expect } from 'vitest';
import { cleanup, configure } from '@testing-library/react';

// Register the jest-dom matchers explicitly. The side-effect import
// '@testing-library/jest-dom/vitest' runs only once per worker process (Node
// caches the module), so a second test file in the same worker would get a
// fresh `expect` without the matchers ("Invalid Chai property:
// toBeInTheDocument"). This setup file runs for every test file.
expect.extend(matchers);

// Screens render through the router, the query cache and a fake fetch: allow
// findBy*/waitFor a little longer than the 1 s default on a busy CI machine.
configure({ asyncUtilTimeout: 3000 });

afterEach(() => {
  cleanup();
});
