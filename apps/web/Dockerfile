# syntax=docker/dockerfile:1
# RoadTrack web image. Build context: repository root.

# ---- Build stage: compile the SPA ----
FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspace @roadtrack/web

COPY packages/shared/src packages/shared/src
COPY apps/web/index.html apps/web/vite.config.js apps/web/
COPY apps/web/src apps/web/src
RUN npm run build --workspace @roadtrack/web

# ---- Runtime stage: static files + reverse proxy ----
FROM nginx:1.30.8-alpine3.24@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3

COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html

ENV TZ=UTC
EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/ > /dev/null || exit 1
