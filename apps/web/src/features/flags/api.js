// Server state for risk flags (Variant B): list, clear with a note, or
// revoke the flagged approval. The server decides; these hooks only carry
// the request and refresh everything derived afterwards.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RFI_STATUS, ROLES } from '@roadtrack/shared';
import { useApi } from '../../lib/ApiContext.jsx';
import { seg, toQueryString } from '../../lib/query.js';
import { refreshDerived } from '../../lib/refresh.js';

/** @param {{ packageId?: string, rfiId?: string, open?: 'true' | 'false' }} filters */
export function useRiskFlags(filters, options = {}) {
  const api = useApi();
  return useQuery({
    queryKey: ['risk-flags', filters],
    queryFn: async () => (await api.get(`/risk-flags${toQueryString(filters)}`)).flags,
    ...options,
  });
}

export function useClearFlag() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ flag, note }) =>
      (await api.post(`/risk-flags/${seg(flag.id)}/clear`, { note })).flag,
    onSettled: () => refreshDerived(queryClient),
  });
}

/** Revokes the flagged approval; expectedVersion is the flagged RFI's version. */
export function useRevokeFlag() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ flag, reason }) =>
      api.post(`/risk-flags/${seg(flag.id)}/revoke`, {
        expectedVersion: flag.rfi.version,
        reason,
      }),
    onSettled: () => refreshDerived(queryClient),
  });
}

/**
 * Which flag actions to offer. Flags carry no allowedActions, so this only
 * hides buttons that could never work (an engineer assigned to the package;
 * revoke needs a live approval); the server still decides every request.
 */
export function flagActionsFor(user, flag) {
  const engineer =
    user?.role === ROLES.ENGINEER && (user.packageIds ?? []).includes(flag.packageId);
  if (!engineer || !flag.open) return { clear: false, revoke: false };
  const approved =
    flag.rfi.status === RFI_STATUS.APPROVED || flag.rfi.status === RFI_STATUS.PARTLY_APPROVED;
  return { clear: true, revoke: approved };
}
