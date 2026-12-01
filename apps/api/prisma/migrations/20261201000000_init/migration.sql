-- RoadTrack M2 / migration 1: tables, keys, CHECK and exclusion constraints
-- (ARCHITECTURE §5). Functions, triggers and grants follow in the next
-- migrations. Hand-written: Prisma cannot express generated range columns,
-- exclusion constraints or CHECK constraints; schema.prisma mirrors the
-- tables and `prisma migrate diff` must report no drift.
--
-- Conventions: chainage in integer metres, half-open [start_m, end_m);
-- timestamps timestamptz(3) (millisecond precision, the domain's unit);
-- every foreign key ON DELETE RESTRICT ON UPDATE NO ACTION, so no cascade
-- can ever delete history.

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE company_kind AS ENUM ('CONTRACTOR', 'CLIENT');
CREATE TYPE user_role AS ENUM ('CONTRACTOR', 'ENGINEER', 'PROJECT_MANAGER', 'ADMIN');
CREATE TYPE rfi_status AS ENUM ('DRAFT', 'SUBMITTED', 'SCHEDULED', 'INSPECTED', 'APPROVED', 'REJECTED', 'PARTLY_APPROVED', 'REVOKED');
CREATE TYPE rfi_origin AS ENUM ('NEW', 'REJECTION_REVISION', 'PARTIAL_LEFTOVER', 'REVOCATION_REWORK');
CREATE TYPE revocation_source AS ENUM ('LAB_TEST', 'FLAG_RESOLUTION');
CREATE TYPE flag_resolution AS ENUM ('CLEARED', 'REVOKED', 'SUPERSEDED');

-- ---------------------------------------------------------------- reference data

CREATE TABLE company (
  id         integer GENERATED ALWAYS AS IDENTITY,
  name       text NOT NULL,
  kind       company_kind NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT company_pkey PRIMARY KEY (id),
  CONSTRAINT company_name_ck CHECK (btrim(name) <> '')
);
CREATE UNIQUE INDEX company_name_key ON company (name);

-- "user" is a reserved word in PostgreSQL (DEC-20), hence app_user.
CREATE TABLE app_user (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  name          text NOT NULL,
  role          user_role NOT NULL,
  company_id    integer,
  is_active     boolean NOT NULL DEFAULT true,
  token_version integer NOT NULL DEFAULT 0,
  created_at    timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT app_user_pkey PRIMARY KEY (id),
  CONSTRAINT app_user_email_ck CHECK (email = lower(btrim(email)) AND email LIKE '_%@_%'),
  CONSTRAINT app_user_name_ck CHECK (btrim(name) <> ''),
  CONSTRAINT app_user_password_hash_ck CHECK (password_hash <> ''),
  CONSTRAINT app_user_token_version_ck CHECK (token_version >= 0),
  CONSTRAINT app_user_contractor_company_ck CHECK (role <> 'CONTRACTOR' OR company_id IS NOT NULL)
);
CREATE UNIQUE INDEX app_user_email_key ON app_user (email);
CREATE INDEX app_user_company_id_idx ON app_user (company_id);

CREATE TABLE project (
  id         integer GENERATED ALWAYS AS IDENTITY,
  code       text NOT NULL,
  name       text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT project_pkey PRIMARY KEY (id),
  CONSTRAINT project_code_ck CHECK (code ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$'),
  CONSTRAINT project_name_ck CHECK (btrim(name) <> '')
);
CREATE UNIQUE INDEX project_code_key ON project (code);

-- BR-02 / C8: every package covers exactly 0+000 to 20+000. The code appears
-- in RFI numbers (PKG-1/GSB/0042/R1), so it may not contain '/'.
CREATE TABLE package (
  id                    integer GENERATED ALWAYS AS IDENTITY,
  project_id            integer NOT NULL,
  code                  text NOT NULL,
  name                  text NOT NULL,
  start_m               integer NOT NULL DEFAULT 0,
  end_m                 integer NOT NULL DEFAULT 20000,
  contractor_company_id integer NOT NULL,
  created_at            timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT package_pkey PRIMARY KEY (id),
  CONSTRAINT package_code_ck CHECK (code ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$'),
  CONSTRAINT package_name_ck CHECK (btrim(name) <> ''),
  CONSTRAINT package_bounds_ck CHECK (start_m = 0 AND end_m = 20000)
);
CREATE UNIQUE INDEX package_code_key ON package (code);
CREATE INDEX package_project_id_idx ON package (project_id);
CREATE INDEX package_contractor_company_id_idx ON package (contractor_company_id);

CREATE TABLE package_engineer (
  package_id integer NOT NULL,
  user_id    uuid NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT package_engineer_pkey PRIMARY KEY (package_id, user_id)
);
CREATE INDEX package_engineer_user_id_idx ON package_engineer (user_id);

-- Global layer order; frozen once any RFI exists (trigger, migration 2).
CREATE TABLE layer (
  id       integer GENERATED ALWAYS AS IDENTITY,
  code     text NOT NULL,
  name     text NOT NULL,
  sequence integer NOT NULL,
  CONSTRAINT layer_pkey PRIMARY KEY (id),
  CONSTRAINT layer_code_ck CHECK (code ~ '^[A-Z0-9_]+$'),
  CONSTRAINT layer_name_ck CHECK (btrim(name) <> ''),
  CONSTRAINT layer_sequence_ck CHECK (sequence > 0)
);
CREATE UNIQUE INDEX layer_code_key ON layer (code);
CREATE UNIQUE INDEX layer_sequence_key ON layer (sequence);

-- Race-free serial allocation: UPDATE ... SET next_serial = next_serial + 1 RETURNING.
CREATE TABLE rfi_counter (
  package_id  integer NOT NULL,
  layer_id    integer NOT NULL,
  next_serial integer NOT NULL DEFAULT 1,
  CONSTRAINT rfi_counter_pkey PRIMARY KEY (package_id, layer_id),
  CONSTRAINT rfi_counter_next_serial_ck CHECK (next_serial >= 1)
);

-- ---------------------------------------------------------------- RFIs and facts

CREATE TABLE rfi (
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  package_id           integer NOT NULL,
  layer_id             integer NOT NULL,
  serial               integer NOT NULL,
  revision             integer NOT NULL DEFAULT 0,
  parent_rfi_id        uuid,
  root_rfi_id          uuid NOT NULL,
  origin               rfi_origin NOT NULL DEFAULT 'NEW',
  origin_revocation_id uuid,
  start_m              integer NOT NULL,
  end_m                integer NOT NULL,
  chainage             int4range GENERATED ALWAYS AS (int4range(start_m, end_m, '[)')) STORED,
  status               rfi_status NOT NULL DEFAULT 'DRAFT',
  description          text NOT NULL DEFAULT '',
  created_by           uuid NOT NULL,
  submitted_at         timestamptz(3),
  scheduled_for        timestamptz(3),
  scheduled_by         uuid,
  inspected_at         timestamptz(3),
  inspected_by         uuid,
  inspection_notes     text,
  decided_at           timestamptz(3),
  decided_by           uuid,
  decision_reason      text,
  version              integer NOT NULL DEFAULT 0,
  created_at           timestamptz(3) NOT NULL DEFAULT now(),
  updated_at           timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT rfi_pkey PRIMARY KEY (id),
  -- DB8 range validity
  CONSTRAINT rfi_range_ck CHECK (start_m >= 0 AND start_m < end_m),
  CONSTRAINT rfi_serial_ck CHECK (serial >= 1),
  CONSTRAINT rfi_revision_ck CHECK (revision >= 0),
  CONSTRAINT rfi_version_ck CHECK (version >= 0),
  -- DB13 revision-tree shape
  CONSTRAINT rfi_parent_origin_ck CHECK ((parent_rfi_id IS NULL) = (origin = 'NEW')),
  CONSTRAINT rfi_root_self_ck CHECK (parent_rfi_id IS NOT NULL OR root_rfi_id = id),
  CONSTRAINT rfi_revision_origin_ck CHECK ((revision = 0) = (origin = 'NEW')),
  CONSTRAINT rfi_rework_origin_ck CHECK ((origin = 'REVOCATION_REWORK') = (origin_revocation_id IS NOT NULL)),
  -- §7 guards: the columns each status needs are filled in
  CONSTRAINT rfi_submitted_ck CHECK (status = 'DRAFT' OR submitted_at IS NOT NULL),
  CONSTRAINT rfi_scheduled_ck CHECK (
    status IN ('DRAFT', 'SUBMITTED') OR (scheduled_for IS NOT NULL AND scheduled_by IS NOT NULL)),
  CONSTRAINT rfi_inspected_ck CHECK (
    status IN ('DRAFT', 'SUBMITTED', 'SCHEDULED')
    OR (inspected_at IS NOT NULL AND inspected_by IS NOT NULL
        AND inspection_notes IS NOT NULL AND btrim(inspection_notes) <> '')),
  CONSTRAINT rfi_decided_ck CHECK (
    status IN ('DRAFT', 'SUBMITTED', 'SCHEDULED', 'INSPECTED')
    OR (decided_at IS NOT NULL AND decided_by IS NOT NULL)),
  CONSTRAINT rfi_rejected_reason_ck CHECK (
    status <> 'REJECTED' OR (decision_reason IS NOT NULL AND btrim(decision_reason) <> '')),
  -- DB1: open RFIs on one layer never overlap
  CONSTRAINT rfi_open_no_overlap EXCLUDE USING gist (
    package_id WITH =, layer_id WITH =, chainage WITH &&)
    WHERE (status IN ('SUBMITTED', 'SCHEDULED', 'INSPECTED')),
  -- DB10: sibling revisions are always disjoint
  CONSTRAINT rfi_siblings_disjoint EXCLUDE USING gist (parent_rfi_id WITH =, chainage WITH &&)
    WHERE (parent_rfi_id IS NOT NULL),
  -- DB11: one revision per rejection (partial unique, as an exclusion constraint)
  CONSTRAINT rfi_one_revision_per_rejection EXCLUDE USING btree (parent_rfi_id WITH =)
    WHERE (origin = 'REJECTION_REVISION'),
  -- DB12: one rework draft per revocation
  CONSTRAINT rfi_one_rework_per_revocation EXCLUDE USING btree (origin_revocation_id WITH =)
    WHERE (origin = 'REVOCATION_REWORK')
);
-- DB14: RFI number identity
CREATE UNIQUE INDEX rfi_number_key ON rfi (package_id, layer_id, serial, revision);
CREATE INDEX rfi_package_id_layer_id_status_idx ON rfi (package_id, layer_id, status);
CREATE INDEX rfi_root_rfi_id_idx ON rfi (root_rfi_id);
CREATE INDEX rfi_parent_rfi_id_idx ON rfi (parent_rfi_id);
CREATE INDEX rfi_layer_id_idx ON rfi (layer_id);

-- Append-only fact: one approval decision per RFI (DB4).
CREATE TABLE approval_segment (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  rfi_id      uuid NOT NULL,
  package_id  integer NOT NULL,
  layer_id    integer NOT NULL,
  start_m     integer NOT NULL,
  end_m       integer NOT NULL,
  chainage    int4range GENERATED ALWAYS AS (int4range(start_m, end_m, '[)')) STORED,
  approved_by uuid NOT NULL,
  approved_at timestamptz(3) NOT NULL,
  CONSTRAINT approval_segment_pkey PRIMARY KEY (id),
  CONSTRAINT approval_segment_range_ck CHECK (start_m >= 0 AND start_m < end_m)
);
CREATE UNIQUE INDEX approval_segment_rfi_id_key ON approval_segment (rfi_id);
CREATE INDEX approval_segment_package_id_layer_id_idx ON approval_segment (package_id, layer_id);
CREATE INDEX approval_segment_layer_id_idx ON approval_segment (layer_id);
CREATE INDEX approval_segment_approved_by_idx ON approval_segment (approved_by);

-- Append-only fact (Variant B). operation_id groups the pieces revoked by one
-- command (DEC-12).
CREATE TABLE revocation (
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  approval_segment_id uuid NOT NULL,
  operation_id        uuid NOT NULL,
  package_id          integer NOT NULL,
  layer_id            integer NOT NULL,
  start_m             integer NOT NULL,
  end_m               integer NOT NULL,
  chainage            int4range GENERATED ALWAYS AS (int4range(start_m, end_m, '[)')) STORED,
  source              revocation_source NOT NULL,
  source_flag_id      uuid,
  reason              text NOT NULL,
  lab_test_ref        text,
  revoked_by          uuid NOT NULL,
  revoked_at          timestamptz(3) NOT NULL,
  CONSTRAINT revocation_pkey PRIMARY KEY (id),
  CONSTRAINT revocation_range_ck CHECK (start_m >= 0 AND start_m < end_m),
  CONSTRAINT revocation_reason_ck CHECK (btrim(reason) <> ''),
  -- DB8: LAB_TEST requires a lab reference; FLAG_RESOLUTION requires its flag
  CONSTRAINT revocation_source_flag_ck CHECK ((source = 'FLAG_RESOLUTION') = (source_flag_id IS NOT NULL)),
  CONSTRAINT revocation_lab_ref_ck CHECK (
    source <> 'LAB_TEST' OR (lab_test_ref IS NOT NULL AND btrim(lab_test_ref) <> '')),
  -- DB2: no metre of an approval is revoked twice
  CONSTRAINT revocation_no_double EXCLUDE USING gist (approval_segment_id WITH =, chainage WITH &&)
);
CREATE INDEX revocation_package_id_layer_id_idx ON revocation (package_id, layer_id);
CREATE INDEX revocation_operation_id_idx ON revocation (operation_id);
CREATE INDEX revocation_layer_id_idx ON revocation (layer_id);
CREATE INDEX revocation_source_flag_id_idx ON revocation (source_flag_id);
CREATE INDEX revocation_revoked_by_idx ON revocation (revoked_by);

-- One row per contiguous flag piece (DEC-11). Resolution columns are write-once.
CREATE TABLE risk_flag (
  id                       uuid NOT NULL DEFAULT gen_random_uuid(),
  rfi_id                   uuid NOT NULL,
  revocation_id            uuid NOT NULL,
  package_id               integer NOT NULL,
  layer_id                 integer NOT NULL,
  start_m                  integer NOT NULL,
  end_m                    integer NOT NULL,
  chainage                 int4range GENERATED ALWAYS AS (int4range(start_m, end_m, '[)')) STORED,
  raised_at                timestamptz(3) NOT NULL,
  resolved_at              timestamptz(3),
  resolved_by              uuid,
  resolution               flag_resolution,
  resolution_note          text,
  resolution_revocation_id uuid,
  CONSTRAINT risk_flag_pkey PRIMARY KEY (id),
  CONSTRAINT risk_flag_range_ck CHECK (start_m >= 0 AND start_m < end_m),
  -- DB8: resolution columns consistent
  CONSTRAINT risk_flag_resolved_ck CHECK ((resolved_at IS NULL) = (resolution IS NULL)),
  CONSTRAINT risk_flag_resolved_order_ck CHECK (resolved_at IS NULL OR resolved_at >= raised_at),
  CONSTRAINT risk_flag_open_clean_ck CHECK (
    resolution IS NOT NULL
    OR (resolved_by IS NULL AND resolution_note IS NULL AND resolution_revocation_id IS NULL)),
  CONSTRAINT risk_flag_cleared_ck CHECK (
    resolution IS DISTINCT FROM 'CLEARED'
    OR (resolved_by IS NOT NULL AND resolution_note IS NOT NULL AND btrim(resolution_note) <> '')),
  CONSTRAINT risk_flag_revoked_ck CHECK (
    (resolution IS NOT DISTINCT FROM 'REVOKED') = (resolution_revocation_id IS NOT NULL)),
  CONSTRAINT risk_flag_revoked_by_ck CHECK (resolution IS DISTINCT FROM 'REVOKED' OR resolved_by IS NOT NULL),
  -- DEC-11 / DB14: pieces of one (RFI, revocation) never overlap or touch;
  -- the inclusive '[]' range makes touching pieces conflict as well.
  CONSTRAINT risk_flag_pieces_disjoint EXCLUDE USING gist (
    rfi_id WITH =, revocation_id WITH =, int4range(start_m, end_m, '[]') WITH &&)
);
CREATE INDEX risk_flag_package_id_layer_id_idx ON risk_flag (package_id, layer_id);
CREATE INDEX risk_flag_rfi_id_idx ON risk_flag (rfi_id);
CREATE INDEX risk_flag_revocation_id_idx ON risk_flag (revocation_id);
CREATE INDEX risk_flag_layer_id_idx ON risk_flag (layer_id);
CREATE INDEX risk_flag_resolved_by_idx ON risk_flag (resolved_by);
CREATE INDEX risk_flag_resolution_revocation_id_idx ON risk_flag (resolution_revocation_id);

-- DEC-07: immutable status history, written by a trigger (migration 2).
CREATE TABLE rfi_status_history (
  id          bigint GENERATED ALWAYS AS IDENTITY,
  rfi_id      uuid NOT NULL,
  package_id  integer NOT NULL,
  from_status rfi_status,
  to_status   rfi_status NOT NULL,
  changed_at  timestamptz(3) NOT NULL,
  changed_by  uuid NOT NULL,
  request_id  text,
  CONSTRAINT rfi_status_history_pkey PRIMARY KEY (id),
  CONSTRAINT rfi_status_history_change_ck CHECK (from_status IS DISTINCT FROM to_status)
);
CREATE INDEX rfi_status_history_rfi_id_changed_at_idx ON rfi_status_history (rfi_id, changed_at);
CREATE INDEX rfi_status_history_package_id_changed_at_idx ON rfi_status_history (package_id, changed_at);
CREATE INDEX rfi_status_history_changed_by_idx ON rfi_status_history (changed_by);

-- ---------------------------------------------------------------- plans (M7)

CREATE TABLE plan (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  package_id  integer NOT NULL,
  version     integer NOT NULL,
  uploaded_by uuid NOT NULL,
  uploaded_at timestamptz(3) NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  CONSTRAINT plan_pkey PRIMARY KEY (id),
  CONSTRAINT plan_version_ck CHECK (version >= 1),
  -- DB14: one active plan per package
  CONSTRAINT plan_one_active EXCLUDE USING btree (package_id WITH =) WHERE (is_active)
);
CREATE UNIQUE INDEX plan_package_id_version_key ON plan (package_id, version);
CREATE INDEX plan_uploaded_by_idx ON plan (uploaded_by);

CREATE TABLE plan_entry (
  plan_id   uuid NOT NULL,
  layer_id  integer NOT NULL,
  month     date NOT NULL,
  planned_m integer NOT NULL,
  CONSTRAINT plan_entry_pkey PRIMARY KEY (plan_id, layer_id, month),
  CONSTRAINT plan_entry_month_ck CHECK (extract(day FROM month) = 1),
  CONSTRAINT plan_entry_planned_ck CHECK (planned_m >= 0)
);
CREATE INDEX plan_entry_layer_id_idx ON plan_entry (layer_id);

-- ---------------------------------------------------------------- audit (append-only)

CREATE TABLE audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY,
  entity_type text NOT NULL,
  entity_id   text NOT NULL,
  action      text NOT NULL,
  actor_id    uuid,
  actor_role  user_role,
  old_value   jsonb,
  new_value   jsonb,
  reason      text,
  request_id  text,
  created_at  timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT audit_log_pkey PRIMARY KEY (id),
  CONSTRAINT audit_log_entity_ck CHECK (btrim(entity_type) <> '' AND btrim(entity_id) <> ''),
  CONSTRAINT audit_log_action_ck CHECK (btrim(action) <> ''),
  CONSTRAINT audit_log_actor_ck CHECK ((actor_id IS NULL) = (actor_role IS NULL))
);
CREATE INDEX audit_log_entity_type_entity_id_created_at_idx ON audit_log (entity_type, entity_id, created_at);
CREATE INDEX audit_log_actor_id_idx ON audit_log (actor_id);

-- ---------------------------------------------------------------- foreign keys

ALTER TABLE app_user ADD CONSTRAINT app_user_company_id_fkey FOREIGN KEY (company_id) REFERENCES company (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE package ADD CONSTRAINT package_project_id_fkey FOREIGN KEY (project_id) REFERENCES project (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE package ADD CONSTRAINT package_contractor_company_id_fkey FOREIGN KEY (contractor_company_id) REFERENCES company (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE package_engineer ADD CONSTRAINT package_engineer_package_id_fkey FOREIGN KEY (package_id) REFERENCES package (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE package_engineer ADD CONSTRAINT package_engineer_user_id_fkey FOREIGN KEY (user_id) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi_counter ADD CONSTRAINT rfi_counter_package_id_fkey FOREIGN KEY (package_id) REFERENCES package (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi_counter ADD CONSTRAINT rfi_counter_layer_id_fkey FOREIGN KEY (layer_id) REFERENCES layer (id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE rfi ADD CONSTRAINT rfi_package_id_fkey FOREIGN KEY (package_id) REFERENCES package (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi ADD CONSTRAINT rfi_layer_id_fkey FOREIGN KEY (layer_id) REFERENCES layer (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi ADD CONSTRAINT rfi_parent_rfi_id_fkey FOREIGN KEY (parent_rfi_id) REFERENCES rfi (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi ADD CONSTRAINT rfi_root_rfi_id_fkey FOREIGN KEY (root_rfi_id) REFERENCES rfi (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi ADD CONSTRAINT rfi_origin_revocation_id_fkey FOREIGN KEY (origin_revocation_id) REFERENCES revocation (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi ADD CONSTRAINT rfi_created_by_fkey FOREIGN KEY (created_by) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi ADD CONSTRAINT rfi_scheduled_by_fkey FOREIGN KEY (scheduled_by) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi ADD CONSTRAINT rfi_inspected_by_fkey FOREIGN KEY (inspected_by) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi ADD CONSTRAINT rfi_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE approval_segment ADD CONSTRAINT approval_segment_rfi_id_fkey FOREIGN KEY (rfi_id) REFERENCES rfi (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE approval_segment ADD CONSTRAINT approval_segment_package_id_fkey FOREIGN KEY (package_id) REFERENCES package (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE approval_segment ADD CONSTRAINT approval_segment_layer_id_fkey FOREIGN KEY (layer_id) REFERENCES layer (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE approval_segment ADD CONSTRAINT approval_segment_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE revocation ADD CONSTRAINT revocation_approval_segment_id_fkey FOREIGN KEY (approval_segment_id) REFERENCES approval_segment (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE revocation ADD CONSTRAINT revocation_package_id_fkey FOREIGN KEY (package_id) REFERENCES package (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE revocation ADD CONSTRAINT revocation_layer_id_fkey FOREIGN KEY (layer_id) REFERENCES layer (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE revocation ADD CONSTRAINT revocation_source_flag_id_fkey FOREIGN KEY (source_flag_id) REFERENCES risk_flag (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE revocation ADD CONSTRAINT revocation_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE risk_flag ADD CONSTRAINT risk_flag_rfi_id_fkey FOREIGN KEY (rfi_id) REFERENCES rfi (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE risk_flag ADD CONSTRAINT risk_flag_revocation_id_fkey FOREIGN KEY (revocation_id) REFERENCES revocation (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE risk_flag ADD CONSTRAINT risk_flag_package_id_fkey FOREIGN KEY (package_id) REFERENCES package (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE risk_flag ADD CONSTRAINT risk_flag_layer_id_fkey FOREIGN KEY (layer_id) REFERENCES layer (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE risk_flag ADD CONSTRAINT risk_flag_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE risk_flag ADD CONSTRAINT risk_flag_resolution_revocation_id_fkey FOREIGN KEY (resolution_revocation_id) REFERENCES revocation (id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE rfi_status_history ADD CONSTRAINT rfi_status_history_rfi_id_fkey FOREIGN KEY (rfi_id) REFERENCES rfi (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi_status_history ADD CONSTRAINT rfi_status_history_package_id_fkey FOREIGN KEY (package_id) REFERENCES package (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE rfi_status_history ADD CONSTRAINT rfi_status_history_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE plan ADD CONSTRAINT plan_package_id_fkey FOREIGN KEY (package_id) REFERENCES package (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE plan ADD CONSTRAINT plan_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE plan_entry ADD CONSTRAINT plan_entry_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES plan (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE plan_entry ADD CONSTRAINT plan_entry_layer_id_fkey FOREIGN KEY (layer_id) REFERENCES layer (id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE audit_log ADD CONSTRAINT audit_log_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
