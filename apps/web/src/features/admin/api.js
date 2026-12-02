// Admin server state (/api/v1/admin/*, role ADMIN).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/ApiContext.jsx';

export const adminKey = (name) => ['admin', name];

/** GET /admin/<name>; the whole response body is the data. */
export function useAdminQuery(name, options = {}) {
  const api = useApi();
  return useQuery({
    queryKey: adminKey(name),
    queryFn: () => api.get(`/admin/${name}`),
    ...options,
  });
}

/**
 * A write that refreshes the given admin lists afterwards.
 * @param {(api: object, vars: any) => Promise<any>} send
 * @param {string[]} refresh admin list names to refetch
 */
export function useAdminMutation(send, refresh) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars) => send(api, vars),
    onSuccess: async () => {
      await Promise.all(
        refresh.map((name) => queryClient.invalidateQueries({ queryKey: adminKey(name) })),
      );
      // packages and layers are also read outside the admin area
      if (refresh.includes('packages')) queryClient.invalidateQueries({ queryKey: ['packages'] });
      if (refresh.includes('layers')) queryClient.invalidateQueries({ queryKey: ['layers'] });
    },
  });
}
