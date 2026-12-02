// Server state for RFIs, packages and layers (TanStack Query).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RFI_ACTIONS } from '@roadtrack/shared';
import { useApi } from '../../lib/ApiContext.jsx';
import { seg, toQueryString } from '../../lib/query.js';
import { refreshDerived } from '../../lib/refresh.js';

export const rfiKeys = {
  all: ['rfis'],
  list: (filters) => ['rfis', 'list', filters],
  detail: (id) => ['rfis', 'detail', id],
};

/** Visible packages (scoped by the server). */
export function usePackages() {
  const api = useApi();
  return useQuery({
    queryKey: ['packages'],
    queryFn: async () => (await api.get('/packages')).packages,
    staleTime: 5 * 60_000,
  });
}

/** The layer list, top (BC) to bottom (Embankment): GET /layers (bottom first). */
export function useLayers() {
  const api = useApi();
  return useQuery({
    queryKey: ['layers'],
    staleTime: 5 * 60_000,
    queryFn: async () => [...(await api.get('/layers')).layers].reverse(),
  });
}

/** @param {{ packageId?: string, layerId?: string, status?: string, from?: string, to?: string }} filters */
export function useRfiList(filters) {
  const api = useApi();
  return useQuery({
    queryKey: rfiKeys.list(filters),
    queryFn: () => api.get(`/rfis${toQueryString(filters)}`),
  });
}

export function useRfi(id) {
  const api = useApi();
  return useQuery({
    queryKey: rfiKeys.detail(id),
    queryFn: async () => (await api.get(`/rfis/${seg(id)}`)).rfi,
    staleTime: 0,
  });
}

/** URL path of each command (partApprove is /partial-approve). */
const ACTION_PATH = {
  [RFI_ACTIONS.SUBMIT]: 'submit',
  [RFI_ACTIONS.SCHEDULE]: 'schedule',
  [RFI_ACTIONS.INSPECT]: 'inspect',
  [RFI_ACTIONS.APPROVE]: 'approve',
  [RFI_ACTIONS.REJECT]: 'reject',
  [RFI_ACTIONS.PART_APPROVE]: 'partial-approve',
  [RFI_ACTIONS.REVISE]: 'revise',
};

/**
 * Variant B: what revoking from..to of an approval would do (no writes).
 * A mutation, not a query: it runs only when the engineer asks for it.
 */
export function useRevocationPreview(rfi) {
  const api = useApi();
  return useMutation({
    mutationFn: async ({ from, to }) =>
      (await api.get(`/rfis/${seg(rfi.id)}/revocation-impact${toQueryString({ from, to })}`))
        .impact,
  });
}

/** POST /rfis/:id/revoke {expectedVersion, from, to, reason, labTestRef}. */
export function useRevokeRfi(rfi) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      api.post(`/rfis/${seg(rfi.id)}/revoke`, { expectedVersion: rfi.version, ...body }),
    onSettled: () => refreshDerived(queryClient),
  });
}

/**
 * Runs a command on an RFI with the version the user is looking at
 * (expectedVersion; 409 STALE_RFI when someone acted first). Whatever the
 * outcome, the RFI and the lists are refetched.
 */
export function useRfiCommand(rfi) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ action, body = {} }) =>
      (
        await api.post(`/rfis/${seg(rfi.id)}/${ACTION_PATH[action]}`, {
          expectedVersion: rfi.version,
          ...body,
        })
      ).rfi,
    onSettled: () => refreshDerived(queryClient),
  });
}

export function useCreateRfi() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body) => (await api.post('/rfis', body)).rfi,
    onSettled: () => refreshDerived(queryClient),
  });
}

export function useEditRfi(id) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body) => (await api.patch(`/rfis/${seg(id)}`, body)).rfi,
    onSettled: () => refreshDerived(queryClient),
  });
}

/** Submits a freshly saved draft (used by "Save & submit"). */
export function useSubmitRfi() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (rfi) =>
      (await api.post(`/rfis/${seg(rfi.id)}/submit`, { expectedVersion: rfi.version })).rfi,
    onSettled: () => refreshDerived(queryClient),
  });
}
