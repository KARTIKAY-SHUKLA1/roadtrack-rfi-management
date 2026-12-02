import { RFI_STATUS } from '@roadtrack/shared';
import { STATUS_LABEL } from '../lib/format.js';

// Status colours follow the strip vocabulary (ARCHITECTURE §10): approved
// green, partly approved teal, under inspection blue/amber, rejected red,
// revoked dark red, draft grey. Risk flags (AT_RISK) are orange elsewhere.
const COLOURS = {
  [RFI_STATUS.DRAFT]: 'bg-slate-100 text-slate-700 ring-slate-300',
  [RFI_STATUS.SUBMITTED]: 'bg-sky-50 text-sky-800 ring-sky-300',
  [RFI_STATUS.SCHEDULED]: 'bg-blue-50 text-blue-800 ring-blue-300',
  [RFI_STATUS.INSPECTED]: 'bg-amber-50 text-amber-900 ring-amber-300',
  [RFI_STATUS.APPROVED]: 'bg-emerald-50 text-emerald-800 ring-emerald-300',
  [RFI_STATUS.PARTLY_APPROVED]: 'bg-teal-50 text-teal-800 ring-teal-300',
  [RFI_STATUS.REJECTED]: 'bg-rose-50 text-rose-800 ring-rose-300',
  [RFI_STATUS.REVOKED]: 'bg-red-900 text-white ring-red-900',
};

export function StatusBadge({ status, className = '' }) {
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${
        COLOURS[status] ?? COLOURS[RFI_STATUS.DRAFT]
      } ${className}`}
    >
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

/** Orange "at risk" marker for risk flags (Variant B). */
export function RiskBadge({ open }) {
  return open ? (
    <span className="inline-flex items-center rounded-full bg-orange-50 px-2.5 py-0.5 text-xs font-medium text-orange-800 ring-1 ring-inset ring-orange-300">
      At risk
    </span>
  ) : (
    <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 ring-1 ring-inset ring-slate-300">
      Resolved
    </span>
  );
}
