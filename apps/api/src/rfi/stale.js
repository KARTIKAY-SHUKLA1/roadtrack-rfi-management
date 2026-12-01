// 409 STALE_RFI (ARCHITECTURE §13, BR-13): the client acted on an old version.
// The message says who changed the RFI last, what they did and when, e.g.
// "Already approved by Eng. Rao at 14:02:11 IST", so the second of two
// engineers acting at the same moment sees a clear explanation (panel step 4).
import { ERROR_CODES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';

/** Times are stored in UTC and shown in IST (ARCHITECTURE §5). */
export const DISPLAY_TIME_ZONE = 'Asia/Kolkata';

const PAST = Object.freeze({
  create: 'created',
  edit: 'edited',
  submit: 'submitted',
  schedule: 'scheduled',
  inspect: 'inspected',
  approve: 'approved',
  reject: 'rejected',
  partApprove: 'partly approved',
  revoke: 'revoked',
  revise: 'revised',
});

/** "14:02:11 IST" */
export function formatTime(date) {
  const time = date.toLocaleTimeString('en-GB', { timeZone: DISPLAY_TIME_ZONE, hour12: false });
  return `${time} IST`;
}

/** The sentence for the last change of an RFI. */
export function staleMessage({ action, actorName, at }) {
  const verb = PAST[action] ?? 'changed';
  const who = actorName ? ` by ${actorName}` : '';
  return `Already ${verb}${who} at ${formatTime(at)}. Reload the RFI to see the current state.`;
}

/**
 * Builds the STALE_RFI error from the RFI's latest audit row.
 * @param {object} tx Prisma client
 * @param {{ id: string, version: number, status: string }} rfi the current (domain) RFI
 */
export async function staleError(tx, rfi) {
  const last = await tx.auditLog.findFirst({
    where: { entityType: 'rfi', entityId: rfi.id },
    orderBy: { id: 'desc' },
    select: { action: true, createdAt: true, actor: { select: { name: true } } },
  });
  const message = last
    ? staleMessage({ action: last.action, actorName: last.actor?.name, at: last.createdAt })
    : 'This RFI has changed. Reload it to see the current state.';
  return new AppError(409, ERROR_CODES.STALE_RFI, message, {
    currentVersion: rfi.version,
    status: rfi.status,
    ...(last && {
      lastChange: {
        action: last.action,
        by: last.actor?.name ?? null,
        at: last.createdAt.toISOString(),
      },
    }),
  });
}
