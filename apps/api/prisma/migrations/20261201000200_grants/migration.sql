-- RoadTrack M2 / migration 3: privileges of the application role (DB15,
-- ARCHITECTURE §5, §14, §15).
--
-- The API connects as roadtrack_app, never as the schema owner. History is
-- protected twice: the DB9 triggers refuse UPDATE / DELETE / TRUNCATE on
-- append-only tables, and the role is not even granted those privileges.
--
--   SELECT, INSERT          audit_log, approval_segment, revocation,
--                           rfi_status_history, plan_entry   (append-only)
--   SELECT, INSERT, UPDATE  rfi, risk_flag, rfi_counter, plan, app_user,
--                           company, project, package, layer
--   SELECT, INSERT, DELETE  package_engineer                 (unassigning)
--   SELECT                  _prisma_migrations
--   USAGE, SELECT           every sequence (identity columns)
-- No other DELETE, no TRUNCATE, no DDL. Functions keep the default EXECUTE
-- for PUBLIC; they are SECURITY INVOKER and so run with these privileges.

-- Docker's initdb script creates the role first (with LOGIN and a password);
-- elsewhere (CI, tests) it is created here without LOGIN. Roles are
-- cluster-wide, so two databases migrated at the same moment may race.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'roadtrack_app') THEN
    CREATE ROLE roadtrack_app NOLOGIN;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL; -- created concurrently by another migration run
END
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM roadtrack_app;

GRANT USAGE ON SCHEMA public TO roadtrack_app;

GRANT SELECT, INSERT ON audit_log, approval_segment, revocation, rfi_status_history, plan_entry
  TO roadtrack_app;
GRANT SELECT, INSERT, UPDATE ON rfi, risk_flag, rfi_counter, plan, app_user, company, project, package, layer
  TO roadtrack_app;
GRANT SELECT, INSERT, DELETE ON package_engineer TO roadtrack_app;
GRANT SELECT ON _prisma_migrations TO roadtrack_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO roadtrack_app;
