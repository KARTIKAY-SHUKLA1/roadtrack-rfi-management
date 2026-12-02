// The audit trail (GET /audit, newest first, paged with before=<nextBefore>).
import { useInfiniteQuery } from '@tanstack/react-query';
import { useApi } from '../../lib/ApiContext.jsx';
import { toQueryString } from '../../lib/query.js';

/** @param {{ entityType?: string, entityId?: string, action?: string, limit?: number }} filters */
export function useAudit(filters, options = {}) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: ['audit', filters],
    initialPageParam: undefined,
    queryFn: ({ pageParam }) =>
      api.get(`/audit${toQueryString({ ...filters, before: pageParam })}`),
    getNextPageParam: (last) => last.nextBefore ?? undefined,
    staleTime: 0,
    ...options,
  });
}
