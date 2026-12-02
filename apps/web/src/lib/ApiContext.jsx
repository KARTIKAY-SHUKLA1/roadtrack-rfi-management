import { createContext, useContext } from 'react';

const ApiContext = createContext(null);

/** Provides the API client (lib/apiClient.js) to every screen. */
export function ApiProvider({ api, children }) {
  return <ApiContext.Provider value={api}>{children}</ApiContext.Provider>;
}

export function useApi() {
  const api = useContext(ApiContext);
  if (api === null) throw new Error('useApi must be used inside <ApiProvider>');
  return api;
}
