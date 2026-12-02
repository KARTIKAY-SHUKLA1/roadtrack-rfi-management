// Admin setup (brief: "Admin sets up packages (each 20 km, from 0+000 to
// 20+000), the layer order and users"; ARCHITECTURE §5, §13, §16; DEC-30,
// DEC-36). Every change runs in runConfigCommand (config lock EXCLUSIVE, so
// it never interleaves with RFI commands) and writes an audit row. Business
// guards are checked here first with clear errors; the database enforces
// the same rules as a backstop (package bounds, company kinds, engineer
// role, layer order frozen once RFIs exist).
import { ERROR_CODES, ROLES } from '@roadtrack/shared';
import { AppError } from '../lib/errors.js';
import { runConfigCommand } from '../db/transactions.js';
import { writeAudit } from '../db/audit.js';
import { hashPassword } from '../auth/passwords.js';

const CODE = /^[A-Z0-9]+(-[A-Z0-9]+)*$/;
const LAYER_CODE = /^[A-Z0-9_]+$/;
const notFound = () => new AppError(404, ERROR_CODES.NOT_FOUND, 'Not found.');
const bad = (message, details) => new AppError(400, ERROR_CODES.VALIDATION, message, details);
const conflict = (message) => new AppError(409, ERROR_CODES.INVALID_TRANSITION, message);

function audit(tx, ctx, entityType, entityId, action, oldValue, newValue) {
  return writeAudit(tx, {
    entityType,
    entityId,
    action,
    actor: ctx.actor,
    oldValue,
    newValue,
    requestId: ctx.requestId,
    at: ctx.now,
  });
}

const run = (prisma, ctx, fn) =>
  runConfigCommand(prisma, { actor: ctx.actor, now: ctx.now, requestId: ctx.requestId }, fn);

// ---------------------------------------------------------------- users

const USER_SELECT = Object.freeze({
  id: true,
  email: true,
  name: true,
  role: true,
  companyId: true,
  isActive: true,
  company: { select: { id: true, name: true, kind: true } },
  packageAssignments: { select: { packageId: true }, orderBy: { packageId: 'asc' } },
});

const toUser = ({ packageAssignments, ...u }) => ({
  ...u,
  packageIds: packageAssignments.map((a) => a.packageId),
});

export async function listUsers(prisma) {
  const rows = await prisma.user.findMany({
    select: USER_SELECT,
    orderBy: [{ role: 'asc' }, { email: 'asc' }],
  });
  return rows.map(toUser);
}

/** A contractor must belong to a CONTRACTOR company (BR-61, DB3). */
async function checkCompany(tx, role, companyId) {
  if (companyId === null || companyId === undefined) {
    if (role === ROLES.CONTRACTOR)
      throw bad('A contractor user must belong to a contractor company.');
    return;
  }
  const company = await tx.company.findUnique({ where: { id: companyId } });
  if (company === null) throw bad('Unknown company.', { companyId });
  if (role === ROLES.CONTRACTOR && company.kind !== 'CONTRACTOR') {
    throw bad('A contractor user must belong to a contractor company.');
  }
}

/**
 * @param {{ email: string, name: string, role: string, companyId?: number|null, password: string }} input
 *   email already lower-cased
 */
export async function createUser(prisma, ctx, input) {
  const passwordHash = await hashPassword(input.password); // outside the lock: bcrypt is slow
  return run(prisma, ctx, async (tx) => {
    await checkCompany(tx, input.role, input.companyId);
    const row = await tx.user.create({
      data: {
        email: input.email,
        name: input.name,
        role: input.role,
        companyId: input.companyId ?? null,
        passwordHash,
        createdAt: ctx.now,
      },
      select: USER_SELECT,
    });
    const user = toUser(row);
    await audit(tx, ctx, 'user', user.id, 'admin.create', null, {
      email: user.email,
      name: user.name,
      role: user.role,
      companyId: user.companyId,
    });
    return user;
  });
}

/**
 * Edits a user. Role changes, deactivation and password resets end all of
 * the user's sessions (token_version + 1). An admin cannot deactivate or
 * demote themself (no lock-out); an engineer assigned to packages keeps the
 * ENGINEER role until the assignments are removed.
 * @param {{ name?: string, role?: string, companyId?: number|null, isActive?: boolean, password?: string }} input
 */
export async function updateUser(prisma, ctx, userId, input) {
  const passwordHash =
    input.password === undefined ? undefined : await hashPassword(input.password);
  return run(prisma, ctx, async (tx) => {
    const current = await tx.user.findUnique({ where: { id: userId }, select: USER_SELECT });
    if (current === null) throw notFound();
    const role = input.role ?? current.role;
    const companyId = input.companyId === undefined ? current.companyId : input.companyId;
    if (
      userId === ctx.actor.id &&
      (input.isActive === false || (input.role && input.role !== current.role))
    ) {
      throw conflict('You cannot deactivate or change the role of your own account.');
    }
    if (role !== ROLES.ENGINEER && current.packageAssignments.length > 0) {
      throw conflict('Remove the engineer from their packages before changing the role.');
    }
    await checkCompany(tx, role, companyId);
    const endsSessions =
      role !== current.role || input.isActive === false || passwordHash !== undefined;
    const data = {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.role !== undefined && { role }),
      ...(input.companyId !== undefined && { companyId }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
      ...(passwordHash !== undefined && { passwordHash }),
      ...(endsSessions && { tokenVersion: { increment: 1 } }),
    };
    const row = await tx.user.update({ where: { id: userId }, data, select: USER_SELECT });
    const user = toUser(row);
    const changed = (k) => input[k] !== undefined && input[k] !== current[k];
    await audit(
      tx,
      ctx,
      'user',
      userId,
      'admin.update',
      Object.fromEntries(
        ['name', 'role', 'companyId', 'isActive'].filter(changed).map((k) => [k, current[k]]),
      ),
      {
        ...Object.fromEntries(
          ['name', 'role', 'companyId', 'isActive'].filter(changed).map((k) => [k, user[k]]),
        ),
        ...(passwordHash !== undefined && { passwordReset: true }),
        sessionsEnded: endsSessions,
      },
    );
    return user;
  });
}

// ---------------------------------------------------------------- companies and projects

export const listCompanies = (prisma) =>
  prisma.company.findMany({
    select: { id: true, name: true, kind: true },
    orderBy: { name: 'asc' },
  });

export async function createCompany(prisma, ctx, { name, kind }) {
  return run(prisma, ctx, async (tx) => {
    const company = await tx.company.create({
      data: { name, kind, createdAt: ctx.now },
      select: { id: true, name: true, kind: true },
    });
    await audit(tx, ctx, 'company', company.id, 'admin.create', null, company);
    return company;
  });
}

export const listProjects = (prisma) =>
  prisma.project.findMany({
    select: { id: true, code: true, name: true },
    orderBy: { code: 'asc' },
  });

export async function createProject(prisma, ctx, { code, name }) {
  if (!CODE.test(code))
    throw bad('A project code uses capital letters, digits and single hyphens.');
  return run(prisma, ctx, async (tx) => {
    const project = await tx.project.create({
      data: { code, name, createdAt: ctx.now },
      select: { id: true, code: true, name: true },
    });
    await audit(tx, ctx, 'project', project.id, 'admin.create', null, project);
    return project;
  });
}

// ---------------------------------------------------------------- packages

const PACKAGE_SELECT = Object.freeze({
  id: true,
  code: true,
  name: true,
  startM: true,
  endM: true,
  project: { select: { id: true, code: true, name: true } },
  contractorCompany: { select: { id: true, name: true } },
  engineers: { select: { userId: true }, orderBy: { userId: 'asc' } },
});

const toPackage = ({ engineers, ...p }) => ({ ...p, engineerIds: engineers.map((e) => e.userId) });

export async function listPackages(prisma) {
  const rows = await prisma.package.findMany({ select: PACKAGE_SELECT, orderBy: { code: 'asc' } });
  return rows.map(toPackage);
}

/** A package always covers 0+000 to 20+000 (BR-02) and goes to a contractor company. */
export async function createPackage(prisma, ctx, { code, name, projectId, contractorCompanyId }) {
  if (!CODE.test(code))
    throw bad('A package code uses capital letters, digits and single hyphens.');
  return run(prisma, ctx, async (tx) => {
    if ((await tx.project.findUnique({ where: { id: projectId } })) === null) {
      throw bad('Unknown project.', { projectId });
    }
    const company = await tx.company.findUnique({ where: { id: contractorCompanyId } });
    if (company === null || company.kind !== 'CONTRACTOR') {
      throw bad('A package is given to a contractor company.', { contractorCompanyId });
    }
    const row = await tx.package.create({
      data: {
        code,
        name,
        projectId,
        contractorCompanyId,
        startM: 0,
        endM: 20000,
        createdAt: ctx.now,
      },
      select: PACKAGE_SELECT,
    });
    const pkg = toPackage(row);
    await audit(tx, ctx, 'package', pkg.id, 'admin.create', null, {
      code,
      name,
      projectId,
      contractorCompanyId,
      startM: 0,
      endM: 20000,
    });
    return pkg;
  });
}

/** Replaces the engineers assigned to a package (who may act on it). */
export async function setPackageEngineers(prisma, ctx, packageId, userIds) {
  const wanted = [...new Set(userIds)];
  return run(prisma, ctx, async (tx) => {
    const pkg = await tx.package.findUnique({ where: { id: packageId }, select: PACKAGE_SELECT });
    if (pkg === null) throw notFound();
    const users = await tx.user.findMany({
      where: { id: { in: wanted } },
      select: { id: true, role: true },
    });
    const invalid = wanted.filter((id) => users.find((u) => u.id === id)?.role !== ROLES.ENGINEER);
    if (invalid.length > 0)
      throw bad('Only engineers can be assigned to a package.', { userIds: invalid });
    const before = pkg.engineers.map((e) => e.userId);
    const removed = before.filter((id) => !wanted.includes(id));
    const added = wanted.filter((id) => !before.includes(id));
    if (removed.length > 0) {
      await tx.packageEngineer.deleteMany({ where: { packageId, userId: { in: removed } } });
    }
    if (added.length > 0) {
      await tx.packageEngineer.createMany({
        data: added.map((userId) => ({ packageId, userId, createdAt: ctx.now })),
      });
    }
    await audit(
      tx,
      ctx,
      'package',
      packageId,
      'admin.engineers',
      { engineerIds: before },
      { engineerIds: [...wanted].sort() },
    );
    return toPackage(
      await tx.package.findUnique({ where: { id: packageId }, select: PACKAGE_SELECT }),
    );
  });
}

// ---------------------------------------------------------------- layers

const FROZEN =
  'The layer order is frozen once any RFI exists, because every layer rule depends on it.';

export async function listLayers(prisma) {
  const [layers, rfis] = await Promise.all([
    prisma.layer.findMany({
      select: { id: true, code: true, name: true, sequence: true },
      orderBy: { sequence: 'asc' },
    }),
    prisma.rfi.count(),
  ]);
  return { layers, frozen: rfis > 0 };
}

export async function addLayer(prisma, ctx, { code, name }) {
  if (!LAYER_CODE.test(code))
    throw bad('A layer code uses capital letters, digits and underscores.');
  return run(prisma, ctx, async (tx) => {
    if ((await tx.rfi.count()) > 0) throw conflict(FROZEN);
    const top = await tx.layer.findFirst({ orderBy: { sequence: 'desc' } });
    const layer = await tx.layer.create({
      data: { code, name, sequence: (top?.sequence ?? 0) + 1 },
      select: { id: true, code: true, name: true, sequence: true },
    });
    await audit(tx, ctx, 'layer', layer.id, 'admin.create', null, layer);
    return layer;
  });
}

/** Reorders the layers: `layerIds` from bottom to top, a permutation of all of them. */
export async function reorderLayers(prisma, ctx, layerIds) {
  return run(prisma, ctx, async (tx) => {
    if ((await tx.rfi.count()) > 0) throw conflict(FROZEN);
    const layers = await tx.layer.findMany({ orderBy: { sequence: 'asc' } });
    const ids = layers.map((l) => l.id);
    const valid =
      layerIds.length === ids.length &&
      new Set(layerIds).size === ids.length &&
      layerIds.every((id) => ids.includes(id));
    if (!valid) throw bad('Give every layer exactly once, from bottom to top.', { layerIds });
    // two phases, because sequence is unique
    const offset = layers.length + 1000;
    for (const layer of layers) {
      await tx.layer.update({
        where: { id: layer.id },
        data: { sequence: layer.sequence + offset },
      });
    }
    for (const [i, id] of layerIds.entries()) {
      await tx.layer.update({ where: { id }, data: { sequence: i + 1 } });
    }
    await audit(tx, ctx, 'layer', 'order', 'admin.reorder', { layerIds: ids }, { layerIds });
    return (await listLayersTx(tx)).layers;
  });
}

async function listLayersTx(tx) {
  return {
    layers: await tx.layer.findMany({
      select: { id: true, code: true, name: true, sequence: true },
      orderBy: { sequence: 'asc' },
    }),
  };
}
