// Authentication service: login, logout and the per-request session check
// (ARCHITECTURE §15). Pure data access and decisions; HTTP (cookies, status
// codes) stays in the routes and middleware.
import { writeAudit } from '../db/audit.js';
import { verifyPassword } from './passwords.js';

const USER_FIELDS = Object.freeze({
  id: true,
  email: true,
  name: true,
  role: true,
  companyId: true,
  isActive: true,
  tokenVersion: true,
  passwordHash: true,
  packageAssignments: { select: { packageId: true }, orderBy: { packageId: 'asc' } },
});

/** The user as the API returns it: never the hash or the token version. */
export function toPublicUser(user) {
  return Object.freeze({
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    companyId: user.companyId,
    packageIds: Object.freeze(user.packageAssignments.map((a) => a.packageId)),
  });
}

/**
 * The actor shape the domain expects (domain/types.js Actor): the role and
 * scope of the signed-in user, taken from the database, never from the
 * request body.
 */
export function toActor(user) {
  const actor = {
    id: user.id,
    role: user.role,
    packageIds: Object.freeze(user.packageAssignments.map((a) => a.packageId)),
  };
  if (user.companyId !== null && user.companyId !== undefined) actor.companyId = user.companyId;
  return Object.freeze(actor);
}

/**
 * Checks e-mail and password. Returns the user, or null for an unknown
 * e-mail, an inactive account or a wrong password (one answer for all, and
 * one bcrypt comparison for all, so neither the response nor its timing
 * reveals which e-mails exist).
 * @param {object} prisma
 * @param {{ email: string, password: string }} credentials email already normalised
 */
export async function authenticate(prisma, { email, password }) {
  const user = await prisma.user.findUnique({ where: { email }, select: USER_FIELDS });
  const usable = user !== null && user.isActive;
  const ok = await verifyPassword(password, usable ? user.passwordHash : null);
  return ok && usable ? user : null;
}

/**
 * Loads the user behind verified session claims and checks the session is
 * still valid: the user exists, is active, has the same role as when the
 * session started, and the same token_version (logout increments it).
 * @returns {Promise<object | null>} the user, or null when the session is no longer valid
 */
export async function loadSessionUser(prisma, claims) {
  const user = await prisma.user.findUnique({ where: { id: claims.sub }, select: USER_FIELDS });
  if (user === null || !user.isActive) return null;
  if (user.role !== claims.role || user.tokenVersion !== claims.tv) return null;
  return user;
}

/** Records a successful sign-in in the audit log (a security event). */
export function auditLogin(prisma, user, { at, requestId }) {
  return writeAudit(prisma, {
    entityType: 'user',
    entityId: user.id,
    action: 'auth.login',
    actor: { id: user.id, role: user.role },
    requestId,
    at,
  });
}

/**
 * Ends every session of the user (ARCHITECTURE §15): token_version is
 * incremented, so all tokens carrying the old value stop working at once.
 * The increment is conditional on the version the session carried, so two
 * concurrent logouts increment once. Audited in the same transaction.
 */
export async function logout(prisma, { user, tokenVersion, at, requestId }) {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({
      where: { id: user.id, tokenVersion },
      data: { tokenVersion: { increment: 1 } },
    });
    if (count === 0) return; // already logged out elsewhere
    await writeAudit(tx, {
      entityType: 'user',
      entityId: user.id,
      action: 'auth.logout',
      actor: { id: user.id, role: user.role },
      oldValue: { tokenVersion },
      newValue: { tokenVersion: tokenVersion + 1 },
      requestId,
      at,
    });
  });
}
