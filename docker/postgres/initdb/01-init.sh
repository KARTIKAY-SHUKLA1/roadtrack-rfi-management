#!/usr/bin/env bash
# Runs once, when the PostgreSQL data volume is first initialised.
# Creates the least-privilege application role and the test database.
# To re-run it, reset the volume: docker compose down -v
set -e

if [ -z "${APP_DB_PASSWORD:-}" ]; then
  echo "APP_DB_PASSWORD must be set" >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  -v app_password="$APP_DB_PASSWORD" \
  -v app_db="$POSTGRES_DB" <<'EOSQL'
-- Application role: can connect and (from M2) gets only the grants the
-- migrations give it. It does not own the schema and cannot run DDL.
CREATE ROLE roadtrack_app LOGIN PASSWORD :'app_password';
GRANT CONNECT ON DATABASE :"app_db" TO roadtrack_app;

-- Separate database for integration tests.
CREATE DATABASE roadtrack_test;
EOSQL

echo "roadtrack: application role and test database created"
