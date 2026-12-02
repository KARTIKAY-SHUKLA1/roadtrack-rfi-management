// Who is signed in. The session itself is an HttpOnly cookie the SPA never
// sees; the user record comes from GET /auth/me and is cached under ['me'].
// Any 401 from any request sets it to null (lib/queryClient.js), and the
// route guard then sends the user to the sign-in page.
import { createContext, useContext, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/ApiContext.jsx';
import { ME_KEY } from '../../lib/queryClient.js';

const AuthContext = createContext(null);

/** Drops every cached query except the current user (data of the previous session). */
const dropSessionData = (queryClient) =>
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== ME_KEY[0] });

export function AuthProvider({ children }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ME_KEY, queryFn: () => api.me(), staleTime: Infinity });

  const value = useMemo(
    () => ({
      user: me.data ?? null,
      checking: me.isPending,
      error: me.isError ? me.error : null,
      retry: () => me.refetch(),
      async login(email, password) {
        const user = await api.login(email, password);
        dropSessionData(queryClient);
        queryClient.setQueryData(ME_KEY, user);
        return user;
      },
      async logout() {
        try {
          await api.logout();
        } finally {
          // the cached data of this session is dropped at the next sign-in,
          // before any page can read it (dropping it now would make the pages
          // still on screen refetch it)
          queryClient.setQueryData(ME_KEY, null);
        }
      },
    }),
    [api, queryClient, me],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const auth = useContext(AuthContext);
  if (auth === null) throw new Error('useAuth must be used inside <AuthProvider>');
  return auth;
}
