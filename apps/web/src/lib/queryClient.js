import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { ERROR_CODES } from '@roadtrack/shared';
import { ApiError } from './apiClient.js';

export const ME_KEY = ['me'];

/** A session that ended (expired, revoked, role changed): back to sign-in. */
const sessionEnded = (error) =>
  error instanceof ApiError &&
  error.status === 401 &&
  error.code !== ERROR_CODES.INVALID_CREDENTIALS;

/**
 * The app's query client. Client errors (4xx) are never retried: the server
 * has answered and a retry would get the same answer. Any 401 marks the user
 * as signed out, so the route guard sends them to the sign-in page.
 */
export function createQueryClient() {
  let client = null;
  const onError = (error) => {
    if (sessionEnded(error)) client.setQueryData(ME_KEY, null);
  };
  client = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 1,
        refetchOnWindowFocus: false,
        staleTime: 15_000,
      },
      mutations: { retry: false },
    },
  });
  return client;
}
