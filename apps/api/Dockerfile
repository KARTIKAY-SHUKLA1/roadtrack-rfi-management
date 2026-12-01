# syntax=docker/dockerfile:1
# RoadTrack API image. Build context: repository root.
#
# Targets:
#   build    full dependencies + generated Prisma client (not run by itself)
#   migrate  one-shot job: prisma migrate deploy, then the idempotent seed
#   runtime  the API server: production dependencies + generated client only (default)

# ---- Base: workspace manifests only, so dependency layers stay cached ----
FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS base
ENV TZ=UTC
WORKDIR /app
# Every workspace manifest is copied so npm ci can validate the lockfile.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

# ---- Build: full API dependencies (Prisma CLI) and the generated client ----
FROM base AS build
# The Prisma schema engine (used by migrate deploy) needs OpenSSL to detect
# the platform on Alpine. Only the build and migrate stages carry it.
RUN apk add --no-cache openssl
RUN npm ci --workspace @roadtrack/api && npm cache clean --force
COPY apps/api/prisma.config.js apps/api/prisma.config.js
COPY apps/api/prisma apps/api/prisma
# Writes apps/api/generated/prisma (no database connection needed).
RUN npm run db:generate --workspace @roadtrack/api

# ---- Migrate: schema migrations + seed (docker compose service "migrate") ----
FROM build AS migrate
COPY packages/shared/src packages/shared/src
COPY apps/api/src apps/api/src
# No update or telemetry checks from a one-shot job.
ENV CHECKPOINT_DISABLE=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false
USER node
WORKDIR /app/apps/api
# DATABASE_URL (schema owner) and SEED_DATABASE_URL (application role) come
# from the environment. A failed migration or seed exits non-zero.
CMD ["sh", "-c", "npm run db:migrate && npm run db:seed"]

# ---- Runtime: the API server ----
FROM base AS runtime
# Production dependencies of the API workspace only (no dev tooling, no Prisma CLI).
RUN npm ci --omit=dev --workspace @roadtrack/api && npm cache clean --force

# Application source (tests excluded) and the client generated in the build stage.
COPY packages/shared/src packages/shared/src
COPY apps/api/src apps/api/src
COPY --from=build /app/apps/api/generated apps/api/generated

ENV NODE_ENV=production \
    PORT=4000

USER node
WORKDIR /app/apps/api
EXPOSE 4000

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:4000/api/v1/health > /dev/null || exit 1

CMD ["node", "src/server.js"]
