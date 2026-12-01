// Append-only audit trail (ARCHITECTURE §14). Commands call writeAudit inside
// their transaction, so the audit row commits or rolls back with the change it
// describes. audit_log refuses UPDATE and DELETE (DB9).

/**
 * Inserts one audit_log row.
 * @param {object} tx transaction client (from runPackageCommand / runConfigCommand)
 * @param {object} entry
 * @param {string} entry.entityType e.g. 'rfi', 'risk_flag', 'package'
 * @param {string | number} entry.entityId
 * @param {string} entry.action e.g. 'submit', 'approve'
 * @param {{ id: string, role: string } | null} [entry.actor] null for system actions
 * @param {unknown} [entry.oldValue] JSON-serialisable; omitted when undefined or null
 * @param {unknown} [entry.newValue] JSON-serialisable; omitted when undefined or null
 * @param {string | null} [entry.reason]
 * @param {string | null} [entry.requestId]
 * @param {Date} entry.at the command clock (created_at)
 * @returns {Promise<object>} the inserted row
 */
export async function writeAudit(
  tx,
  { entityType, entityId, action, actor, oldValue, newValue, reason, requestId, at },
) {
  if (typeof entityType !== 'string' || entityType.trim() === '') {
    throw new TypeError('writeAudit: entityType is required');
  }
  if (
    (typeof entityId !== 'string' && typeof entityId !== 'number') ||
    String(entityId).trim() === ''
  ) {
    throw new TypeError('writeAudit: entityId is required');
  }
  if (typeof action !== 'string' || action.trim() === '') {
    throw new TypeError('writeAudit: action is required');
  }
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
    throw new TypeError('writeAudit: at must be a valid Date');
  }
  const hasActor = actor !== undefined && actor !== null;

  const data = {
    entityType,
    entityId: String(entityId),
    action,
    actorId: hasActor ? actor.id : null,
    actorRole: hasActor ? actor.role : null,
    reason: reason ?? null,
    requestId: requestId === undefined || requestId === null || requestId === '' ? null : requestId,
    createdAt: at,
  };
  // A JSON column cannot take a plain null through Prisma (it needs
  // Prisma.DbNull); leaving the field out stores SQL NULL.
  if (oldValue !== undefined && oldValue !== null) data.oldValue = oldValue;
  if (newValue !== undefined && newValue !== null) data.newValue = newValue;

  return tx.auditLog.create({ data });
}
