// The SPA root: API client, server-state cache, session, router.
import { useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserRouter, createMemoryRouter } from 'react-router';
import { createApiClient } from './lib/apiClient.js';
import { ApiProvider } from './lib/ApiContext.jsx';
import { createQueryClient } from './lib/queryClient.js';
import { AuthProvider } from './features/auth/AuthContext.jsx';
import { routes } from './routes.jsx';

/**
 * @param {{ initialEntries?: string[] }} props initialEntries: start in memory
 *   at these URLs instead of the browser location (tests)
 */
export default function App({ initialEntries }) {
  const [app] = useState(() => ({
    api: createApiClient(),
    queryClient: createQueryClient(),
    router: initialEntries
      ? createMemoryRouter(routes, { initialEntries })
      : createBrowserRouter(routes),
  }));

  return (
    <ApiProvider api={app.api}>
      <QueryClientProvider client={app.queryClient}>
        <AuthProvider>
          <RouterProvider router={app.router} />
        </AuthProvider>
      </QueryClientProvider>
    </ApiProvider>
  );
}
