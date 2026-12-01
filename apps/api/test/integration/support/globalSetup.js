// Migrates a fresh template database once per integration run, with the
// same command developers, CI and the Docker `migrate` service use. Every
// run therefore proves that the migrations build a database from scratch.
import { execFileSync } from 'node:child_process';
import { TEST_URL, admin, templateName, urlFor } from './db.js';

export default async function setup() {
  if (!TEST_URL) return; // suites skip themselves (or fail when required)
  const template = templateName();
  await admin(async (client) => {
    await client.query(`DROP DATABASE IF EXISTS "${template}" WITH (FORCE)`);
    await client.query(`CREATE DATABASE "${template}"`);
  });
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: urlFor(template) },
    stdio: 'pipe',
    shell: process.platform === 'win32',
  });
  return async () => {
    await admin((client) => client.query(`DROP DATABASE IF EXISTS "${template}" WITH (FORCE)`));
  };
}
