// Idempotent development seed (ARCHITECTURE §19). Run with `npm run db:seed`
// (Docker: the `migrate` service, after `prisma migrate deploy`).
//
// - Development only: refuses to run when NODE_ENV=production.
// - Connects with SEED_DATABASE_URL, else DATABASE_URL. In Docker it runs as
//   the least-privilege roadtrack_app role (INSERT/SELECT/UPDATE grants).
// - Idempotent: rows are found by natural key (company name, user email,
//   project code, package code, layer code, RFI package/layer/serial) and
//   only missing rows are created; existing rows are never changed (existing
//   users are never rehashed). A second run creates and changes nothing.
// - Writes like the API: reference data in one transaction holding the
//   config lock; every RFI step in its own runPackageCommand (package lock,
//   command context for the status-history and integrity triggers), each
//   with an audit row. All timestamps are fixed (seedData.js).
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import { createLogger } from '../lib/logger.js';
import { writeAudit } from './audit.js';
import {
  CONFIG_LOCK,
  LOCK_TIMEOUT,
  TRANSACTION_LIMITS,
  runPackageCommand,
} from './transactions.js';
import {
  ASSIGNMENTS,
  BCRYPT_COST,
  COMPANIES,
  DEFAULT_SEED_PASSWORD,
  LAYERS,
  PACKAGES,
  PROJECT,
  REFERENCE_AT,
  SAMPLE_RFIS,
  USERS,
} from './seedData.js';

const SEED_ACTION = 'seed.create';
const silentLogger = { info() {}, debug() {} };

function assertNotProduction() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('The development seed refuses to run when NODE_ENV=production');
  }
}

/** Creates the reference data that is missing, in one config-locked transaction. */
async function seedReference(prisma, { now, password, counts }) {
  // bcrypt is slow on purpose: hash outside the transaction, and only for
  // users that do not exist yet (existing users are never rehashed).
  const existing = await prisma.user.findMany({
    where: { email: { in: USERS.map((u) => u.email) } },
    select: { email: true },
  });
  const existingEmails = new Set(existing.map((u) => u.email));
  const hashes = new Map();
  for (const user of USERS) {
    if (!existingEmails.has(user.email)) {
      hashes.set(user.email, await bcrypt.hash(password, BCRYPT_COST));
    }
  }

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CONFIG_LOCK[0]}::int, ${CONFIG_LOCK[1]}::int)`;

      const audit = (entityType, entityId, newValue) =>
        writeAudit(tx, {
          entityType,
          entityId,
          action: SEED_ACTION,
          actor: null,
          newValue,
          at: now,
        });

      const companies = new Map();
      for (const { key, name, kind } of COMPANIES) {
        let row = await tx.company.findUnique({ where: { name } });
        if (row === null) {
          row = await tx.company.create({ data: { name, kind, createdAt: now } });
          await audit('company', row.id, { name, kind });
          counts.companies += 1;
        }
        companies.set(key, row);
      }

      let project = await tx.project.findUnique({ where: { code: PROJECT.code } });
      if (project === null) {
        project = await tx.project.create({ data: { ...PROJECT, createdAt: now } });
        await audit('project', project.id, PROJECT);
        counts.projects += 1;
      }

      const layers = new Map();
      for (const layer of LAYERS) {
        let row = await tx.layer.findUnique({ where: { code: layer.code } });
        if (row === null) {
          row = await tx.layer.create({ data: layer });
          await audit('layer', row.id, layer);
          counts.layers += 1;
        }
        layers.set(layer.code, row);
      }

      const users = new Map();
      for (const { key, email, name, role, company } of USERS) {
        let row = await tx.user.findUnique({ where: { email } });
        if (row === null) {
          const companyId = company === null ? null : companies.get(company).id;
          row = await tx.user.create({
            data: { email, name, role, companyId, passwordHash: hashes.get(email), createdAt: now },
          });
          // Never the hash: the audit log is readable by admins.
          await audit('user', row.id, { email, name, role, companyId });
          counts.users += 1;
        }
        users.set(key, row);
      }

      const packages = new Map();
      for (const { code, name, contractor } of PACKAGES) {
        let row = await tx.package.findUnique({ where: { code } });
        if (row === null) {
          const fields = {
            code,
            name,
            projectId: project.id,
            contractorCompanyId: companies.get(contractor).id,
          };
          row = await tx.package.create({ data: { ...fields, createdAt: now } });
          await audit('package', row.id, { ...fields, startM: row.startM, endM: row.endM });
          counts.packages += 1;
        }
        packages.set(code, row);
      }

      for (const [packageCode, userKey] of ASSIGNMENTS) {
        const packageId = packages.get(packageCode).id;
        const userId = users.get(userKey).id;
        const key = { packageId_userId: { packageId, userId } };
        if ((await tx.packageEngineer.findUnique({ where: key })) === null) {
          await tx.packageEngineer.create({ data: { packageId, userId, createdAt: now } });
          await audit('package_engineer', `${packageId}:${userId}`, { packageId, userId });
          counts.assignments += 1;
        }
      }

      return { layers, users, packages };
    },
    { ...TRANSACTION_LIMITS, isolationLevel: 'ReadCommitted' },
  );
}

/** The DRAFT → APPROVED steps of one sample RFI; `from` is the status a step starts from. */
function stepsOf(def, { contractor, engineer }) {
  return [
    { action: 'create', from: null, to: 'DRAFT', actor: contractor, at: def.createdAt },
    {
      action: 'submit',
      from: 'DRAFT',
      to: 'SUBMITTED',
      actor: contractor,
      at: def.submittedAt,
      data: { submittedAt: def.submittedAt },
    },
    {
      action: 'schedule',
      from: 'SUBMITTED',
      to: 'SCHEDULED',
      actor: engineer,
      at: def.scheduledAt,
      data: { scheduledFor: def.scheduledFor, scheduledById: engineer.id },
    },
    {
      action: 'inspect',
      from: 'SCHEDULED',
      to: 'INSPECTED',
      actor: engineer,
      at: def.inspectedAt,
      data: {
        inspectedAt: def.inspectedAt,
        inspectedById: engineer.id,
        inspectionNotes: def.inspectionNotes,
      },
    },
    {
      action: 'approve',
      from: 'INSPECTED',
      to: 'APPROVED',
      actor: engineer,
      at: def.approvedAt,
      data: { decidedAt: def.approvedAt, decidedById: engineer.id },
    },
  ];
}

/** Allocates the next serial of (package, layer) under the package lock. */
async function allocateSerial(tx, packageId, layerId) {
  const [{ serial }] = await tx.$queryRaw`
    INSERT INTO rfi_counter (package_id, layer_id, next_serial)
    VALUES (${packageId}::int, ${layerId}::int, 2)
    ON CONFLICT (package_id, layer_id)
      DO UPDATE SET next_serial = rfi_counter.next_serial + 1
    RETURNING next_serial - 1 AS serial`;
  return Number(serial);
}

/** Runs one RFI step as a package command, with its audit row. */
async function runStep(prisma, { def, pkg, layer, step, rfi }) {
  const actor = { id: step.actor.id, role: step.actor.role };
  const requestId = `seed:${def.package}/${def.layer}/${def.serial}:${step.action}`;
  return runPackageCommand(
    prisma,
    { packageId: pkg.id, actor, now: step.at, requestId },
    async (tx) => {
      if (step.action === 'create') {
        const serial = await allocateSerial(tx, pkg.id, layer.id);
        if (serial !== def.serial) {
          throw new Error(
            `seed: expected ${def.package}/${def.layer} serial ${def.serial}, counter gave ${serial}`,
          );
        }
        const id = randomUUID();
        const created = await tx.rfi.create({
          data: {
            id,
            rootRfiId: id,
            packageId: pkg.id,
            layerId: layer.id,
            serial,
            startM: def.startM,
            endM: def.endM,
            description: def.description,
            createdById: step.actor.id,
            createdAt: step.at,
            updatedAt: step.at,
          },
        });
        await writeAudit(tx, {
          entityType: 'rfi',
          entityId: id,
          action: step.action,
          actor,
          newValue: {
            packageId: pkg.id,
            layerId: layer.id,
            serial,
            revision: 0,
            startM: def.startM,
            endM: def.endM,
            status: 'DRAFT',
            version: 0,
          },
          requestId,
          at: step.at,
        });
        return created;
      }

      if (step.action === 'approve') {
        await tx.approvalSegment.create({
          data: {
            rfiId: rfi.id,
            packageId: pkg.id,
            layerId: layer.id,
            startM: rfi.startM,
            endM: rfi.endM,
            approvedById: step.actor.id,
            approvedAt: step.at,
          },
        });
      }
      const updated = await tx.rfi.update({
        where: { id: rfi.id, version: rfi.version, status: step.from },
        data: { ...step.data, status: step.to, version: rfi.version + 1, updatedAt: step.at },
      });
      await writeAudit(tx, {
        entityType: 'rfi',
        entityId: rfi.id,
        action: step.action,
        actor,
        oldValue: { status: step.from, version: rfi.version },
        newValue: { status: step.to, version: updated.version, ...step.data },
        requestId,
        at: step.at,
      });
      return updated;
    },
  );
}

/** Creates a sample RFI if missing and walks it to APPROVED, resuming where it stopped. */
async function seedRfi(prisma, def, ref, counts) {
  const pkg = ref.packages.get(def.package);
  const layer = ref.layers.get(def.layer);
  const steps = stepsOf(def, {
    contractor: ref.users.get(def.contractor),
    engineer: ref.users.get(def.engineer),
  });

  let rfi = await prisma.rfi.findUnique({
    where: {
      packageId_layerId_serial_revision: {
        packageId: pkg.id,
        layerId: layer.id,
        serial: def.serial,
        revision: 0,
      },
    },
  });
  const current = rfi === null ? null : rfi.status;
  const first = steps.findIndex((step) => step.from === current);
  if (first === -1) {
    if (current === 'APPROVED') return; // already complete: nothing to do
    throw new Error(
      `seed: ${def.package}/${def.layer}/${def.serial} is ${current}; cannot continue the sample workflow`,
    );
  }
  if (rfi === null) counts.rfis += 1;
  for (const step of steps.slice(first)) {
    rfi = await runStep(prisma, { def, pkg, layer, step, rfi });
    counts.steps += 1;
  }
}

/**
 * Seeds the development data. Safe to run repeatedly.
 * @param {object} options
 * @param {object} options.prisma root PrismaClient
 * @param {Date} [options.now] clock of the reference data (default REFERENCE_AT)
 * @param {string} [options.password] password of new users (default DEFAULT_SEED_PASSWORD)
 * @param {{ info: Function }} [options.logger]
 * @returns {Promise<Record<string, number>>} how many rows of each kind were created
 */
export async function seed({
  prisma,
  now = REFERENCE_AT,
  password = DEFAULT_SEED_PASSWORD,
  logger = silentLogger,
}) {
  assertNotProduction();
  if (typeof password !== 'string' || password === '') {
    throw new TypeError('seed: password must be a non-empty string');
  }
  const counts = {
    companies: 0,
    projects: 0,
    layers: 0,
    users: 0,
    packages: 0,
    assignments: 0,
    rfis: 0,
    steps: 0,
  };
  const ref = await seedReference(prisma, { now, password, counts });
  for (const def of SAMPLE_RFIS) {
    await seedRfi(prisma, def, ref, counts);
  }
  logger.info({ created: counts }, 'seed finished');
  return counts;
}

async function main() {
  const logger = createLogger({ level: process.env.LOG_LEVEL ?? 'info' });
  try {
    assertNotProduction();
    const connectionString = process.env.SEED_DATABASE_URL || process.env.DATABASE_URL;
    if (connectionString === undefined || connectionString === '') {
      throw new Error('Set SEED_DATABASE_URL or DATABASE_URL');
    }
    // Imported here so importing this module (tests) needs no generated client.
    const { createPrisma } = await import('./client.js');
    const prisma = createPrisma({ connectionString, max: 2 });
    try {
      await seed({
        prisma,
        password: process.env.SEED_USER_PASSWORD || DEFAULT_SEED_PASSWORD,
        logger,
      });
    } finally {
      await prisma.$disconnect();
    }
  } catch (err) {
    logger.error({ err }, 'seed failed');
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
