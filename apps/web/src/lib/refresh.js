// After any write that can move progress (an RFI command, a revocation, a
// flag resolution), every screen that shows derived state is refetched:
// RFIs, risk flags, reports (strip, dashboard) and the audit trail.
export const DERIVED_KEYS = Object.freeze([['rfis'], ['risk-flags'], ['reports'], ['audit']]);

export const refreshDerived = (queryClient) =>
  Promise.all(DERIVED_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
