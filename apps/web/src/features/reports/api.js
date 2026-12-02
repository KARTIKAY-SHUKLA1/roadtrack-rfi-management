// Server state for the reporting reads (dashboard, strip view, plans). Every
// read takes the same optional asOf (history replay); keys include it, so
// switching dates never mixes figures of two moments.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/ApiContext.jsx';
import { seg, toQueryString } from '../../lib/query.js';

export const reportKeys = {
  all: ['reports'],
  of: (kind, packageId, asOf) => ['reports', kind, String(packageId), asOf ?? 'now'],
};

function useReport(kind, packageId, asOf, pick = (data) => data) {
  const api = useApi();
  return useQuery({
    queryKey: reportKeys.of(kind, packageId, asOf),
    queryFn: async () =>
      pick(await api.get(`/packages/${seg(packageId)}/${kind}${toQueryString({ asOf })}`)),
    enabled: Boolean(packageId),
    staleTime: asOf ? 5 * 60_000 : 0,
  });
}

export const useProgress = (packageId, asOf) => useReport('progress', packageId, asOf);
export const useStrip = (packageId, asOf) =>
  useReport('strip', packageId, asOf, (data) => data.strip);
export const usePlannedVsActual = (packageId, asOf) =>
  useReport('planned-vs-actual', packageId, asOf);
export const useStuck = (packageId, asOf) => useReport('stuck', packageId, asOf);

export function usePlans(packageId) {
  const api = useApi();
  return useQuery({
    queryKey: ['reports', 'plans', String(packageId)],
    queryFn: () => api.get(`/packages/${seg(packageId)}/plans`),
    enabled: Boolean(packageId),
  });
}

/** POST /packages/:id/plans (project manager): a new active plan version. */
export function useUploadPlan(packageId) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (entries) => api.post(`/packages/${seg(packageId)}/plans`, { entries }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: reportKeys.all }),
  });
}
