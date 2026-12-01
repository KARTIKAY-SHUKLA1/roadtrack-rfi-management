import * as matchers from '@testing-library/jest-dom/matchers';
import { afterEach, expect } from 'vitest';
import { cleanup } from '@testing-library/react';

// Register the jest-dom matchers explicitly. The side-effect import
// '@testing-library/jest-dom/vitest' runs only once per worker process (Node
// caches the module), so a second test file in the same worker would get a
// fresh `expect` without the matchers ("Invalid Chai property:
// toBeInTheDocument"). This setup file runs for every test file.
expect.extend(matchers);

afterEach(() => {
  cleanup();
});
