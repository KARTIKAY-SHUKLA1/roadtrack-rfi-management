// Display helpers. Every time is shown in India Standard Time (Asia/Kolkata),
// whatever the browser's own time zone is.
import { RFI_STATUS, ROLES } from '@roadtrack/shared';

const IST = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60 * 1000; // +05:30, no daylight saving

const dateTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const dateTimeSeconds = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** "02 Dec 2026, 14:02 IST"; "—" for no value. */
export function formatDateTime(iso, { seconds = false } = {}) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${(seconds ? dateTimeSeconds : dateTime).format(date)} IST`;
}

/** 500 -> "500 m", 12500 -> "12,500 m". */
export function formatLength(metres) {
  if (typeof metres !== 'number' || !Number.isFinite(metres)) return '—';
  return `${metres.toLocaleString('en-IN')} m`;
}

/**
 * A datetime-local value, read as IST wall-clock time, to ISO 8601 with the
 * +05:30 offset: "2026-12-03T10:30" -> "2026-12-03T10:30:00+05:30".
 * @returns {string | null} null when the value is not a complete date-time
 */
export function istLocalToIso(value) {
  if (typeof value !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return `${value}:00+05:30`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)) return `${value}+05:30`;
  return null;
}

/** An instant as a datetime-local value in IST ("2026-12-03T10:30"). */
export function isoToIstLocal(iso) {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return '';
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 16);
}

export const STATUS_LABEL = Object.freeze({
  [RFI_STATUS.DRAFT]: 'Draft',
  [RFI_STATUS.SUBMITTED]: 'Submitted',
  [RFI_STATUS.SCHEDULED]: 'Scheduled',
  [RFI_STATUS.INSPECTED]: 'Inspected',
  [RFI_STATUS.APPROVED]: 'Approved',
  [RFI_STATUS.REJECTED]: 'Rejected',
  [RFI_STATUS.PARTLY_APPROVED]: 'Partly approved',
  [RFI_STATUS.REVOKED]: 'Revoked',
});

export const ROLE_LABEL = Object.freeze({
  [ROLES.CONTRACTOR]: 'Contractor',
  [ROLES.ENGINEER]: 'Engineer',
  [ROLES.PROJECT_MANAGER]: 'Project manager',
  [ROLES.ADMIN]: 'Admin',
});

export const ORIGIN_LABEL = Object.freeze({
  NEW: 'New RFI',
  REJECTION_REVISION: 'Revision after rejection',
  PARTIAL_LEFTOVER: 'Leftover of a partial approval',
  REVOCATION_REWORK: 'Rework after revocation',
});

const dateOnly = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

/** "02 Dec 2026" (IST); "—" for no value. */
export function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return dateOnly.format(date);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12" -> "Dec 2026"; short: "Dec 26". */
export function formatMonth(month, { short = false } = {}) {
  const match = /^(\d{4})-(\d{2})$/.exec(month ?? '');
  if (!match) return month ?? '—';
  const name = MONTHS[Number(match[2]) - 1] ?? match[2];
  return short ? `${name} ${match[1].slice(2)}` : `${name} ${match[1]}`;
}

/** 1.25 -> "1.25 km", 0 -> "0 km" (up to 3 decimals: whole metres). */
export function formatKm(km) {
  if (typeof km !== 'number' || !Number.isFinite(km)) return '—';
  return `${km.toLocaleString('en-IN', { maximumFractionDigits: 3 })} km`;
}
