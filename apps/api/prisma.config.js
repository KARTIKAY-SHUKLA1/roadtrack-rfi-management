// Prisma CLI configuration (Prisma 7). The CLI (migrate, generate, diff)
// connects with DATABASE_URL: the schema-owner role in Docker (migrate
// service) and CI. `prisma generate` needs no database, so a placeholder URL
// is used when none is set.
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://unset@localhost:5432/unset',
  },
});
