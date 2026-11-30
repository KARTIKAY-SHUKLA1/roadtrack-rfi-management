# syntax=docker/dockerfile:1
# RoadTrack API image. Build context: repository root.
FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a

WORKDIR /app

# 1. Workspace manifests only, so dependency layers are cached until they change.
#    Every workspace manifest is copied so npm ci can validate the lockfile.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

# 2. Production dependencies of the API workspace only (no dev tooling in the image).
RUN npm ci --omit=dev --workspace @roadtrack/api && npm cache clean --force

# 3. Application source (tests excluded).
COPY packages/shared/src packages/shared/src
COPY apps/api/src apps/api/src

ENV NODE_ENV=production \
    PORT=4000 \
    TZ=UTC

USER node
WORKDIR /app/apps/api
EXPOSE 4000

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:4000/api/v1/health > /dev/null || exit 1

CMD ["node", "src/server.js"]
