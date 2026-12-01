-- RoadTrack M2 / migration 2: the database integrity layer (ARCHITECTURE §5
-- "Database-enforced rules", §11, §13, §14). Hand-written and reviewed.
--
-- The application checks every rule first and returns a precise message; the
-- functions and triggers below are the backstop that keeps the stored facts
-- consistent even if application code has a bug. Rules already expressed as
-- keys, CHECK or exclusion constraints in migration 1 (DB1, DB2, DB4, DB8,
-- DB10-DB14) are not repeated here.
--
-- Custom SQLSTATEs (class RT, mapped to HTTP by src/db/errors.js):
--   RT001 package lock not held (DB7)          RT008 command context missing (DB17)
--   RT002 approval overlaps coverage (DB5)     RT009 status vs approval facts (DB18)
--   RT003 submission overlaps coverage (DB6)   RT010 append-only table modified (DB9)
--   RT004 containment breach (DB3)             RT011 flag facts / resolution rewritten (DB9)
--   RT005 relationship breach (DB3)            RT012 RFI identity / frozen range changed (DB9)
--   RT006 RFI status rule (DB16)               RT013 layer order frozen / company kind (DB9)
--   RT007 package invariant at commit (DB19)
--
-- Implementation notes:
-- * Stored generated columns (chainage) are NULL inside BEFORE triggers, so
--   triggers compute the new row's range from start_m / end_m (rt_range).
--   Rows already stored have chainage filled in and use it directly.
-- * When a new row's range is malformed, the BEFORE triggers step aside
--   (RETURN NEW) so the CHECK constraint reports it with its own name (23514).
--   Likewise a reference to a missing row is left to its foreign key (23503).
-- * BEFORE row triggers of one table fire in name order, hence the numeric
--   prefixes: rt_00 lock, rt_10 immutability, rt_20 status, rt_30 shape
--   (containment and relationships), rt_40 coverage overlap. AFTER triggers:
--   rt_50 status history, then the deferred commit-time checks rt_90 / rt_95.
-- * All functions are SECURITY INVOKER (the default): they run with the
--   privileges of the application role, which can read every table it needs.

-- ============================================================================
-- Helpers
-- ============================================================================

-- The half-open range [start_m, end_m), or NULL when the bounds are not a
-- valid non-empty range (the CHECK constraint then rejects the row).
CREATE FUNCTION rt_range(p_start integer, p_end integer) RETURNS int4range
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_start IS NULL OR p_end IS NULL OR p_start < 0 OR p_start >= p_end THEN NULL
    ELSE int4range(p_start, p_end, '[)')
  END
$$;

-- DB16 / ARCHITECTURE §7: the allowed status changes of one RFI row.
-- Revisions are new rows (inserted as DRAFT), never transitions.
CREATE FUNCTION rt_status_transition_allowed(p_from rfi_status, p_to rfi_status) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_from
    WHEN 'DRAFT'           THEN p_to = 'SUBMITTED'
    WHEN 'SUBMITTED'       THEN p_to = 'SCHEDULED'
    WHEN 'SCHEDULED'       THEN p_to = 'INSPECTED'
    WHEN 'INSPECTED'       THEN p_to IN ('APPROVED', 'REJECTED', 'PARTLY_APPROVED')
    WHEN 'APPROVED'        THEN p_to IN ('REVOKED', 'PARTLY_APPROVED')
    WHEN 'PARTLY_APPROVED' THEN p_to = 'REVOKED'
    ELSE false
  END
$$;

-- True when p_user is an ENGINEER assigned to package p_package.
CREATE FUNCTION rt_is_assigned_engineer(p_user uuid, p_package integer) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM app_user u
    JOIN package_engineer pe ON pe.user_id = u.id
    WHERE u.id = p_user AND pe.package_id = p_package AND u.role = 'ENGINEER')
$$;

-- RT005 unless p_user is an ENGINEER assigned to p_package. A user id that
-- does not exist at all is left to the foreign key (23503).
CREATE FUNCTION rt_require_assigned_engineer(p_user uuid, p_package integer, p_what text) RETURNS void
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_user IS NULL OR NOT EXISTS (SELECT 1 FROM app_user WHERE id = p_user) THEN
    RETURN;
  END IF;
  IF NOT rt_is_assigned_engineer(p_user, p_package) THEN
    RAISE EXCEPTION 'DB3: % % is not an ENGINEER assigned to package %', p_what, p_user, p_package
      USING ERRCODE = 'RT005';
  END IF;
END
$$;

-- DB17: the command context set by runPackageCommand (transaction-local
-- settings). A missing or malformed value raises RT008.
CREATE FUNCTION rt_command_actor() RETURNS uuid
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v text := current_setting('roadtrack.actor_id', true);
BEGIN
  IF v IS NULL OR v = '' THEN
    RAISE EXCEPTION 'DB17: command context roadtrack.actor_id is not set (write through runPackageCommand)'
      USING ERRCODE = 'RT008';
  END IF;
  RETURN v::uuid;
EXCEPTION WHEN invalid_text_representation THEN
  RAISE EXCEPTION 'DB17: command context roadtrack.actor_id "%" is not a uuid', v
    USING ERRCODE = 'RT008';
END
$$;

CREATE FUNCTION rt_command_at() RETURNS timestamptz
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v text := current_setting('roadtrack.command_at', true);
BEGIN
  IF v IS NULL OR v = '' THEN
    RAISE EXCEPTION 'DB17: command context roadtrack.command_at is not set (write through runPackageCommand)'
      USING ERRCODE = 'RT008';
  END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN data_exception THEN
  RAISE EXCEPTION 'DB17: command context roadtrack.command_at "%" is not a timestamp', v
    USING ERRCODE = 'RT008';
END
$$;

-- ============================================================================
-- Coverage functions (stable API; mirror apps/api/src/domain/coverage.js)
-- ============================================================================

-- Approved(T) of one layer: the union over segments approved at or before T
-- of (segment - ITS OWN revocations made at or before T). A revocation never
-- subtracts from another segment, so a re-approval counts in full. Each
-- segment's remainder is computed first and the union taken afterwards.
CREATE FUNCTION rt_effective_approved(
  p_package integer, p_layer integer, p_at timestamptz DEFAULT 'infinity'
) RETURNS int4multirange
LANGUAGE sql STABLE AS $$
  SELECT coalesce(range_agg(piece.r), '{}'::int4multirange)
  FROM approval_segment s
  CROSS JOIN LATERAL (
    SELECT int4multirange(s.chainage) - coalesce(range_agg(v.chainage), '{}'::int4multirange) AS remaining
    FROM revocation v
    WHERE v.approval_segment_id = s.id AND v.revoked_at <= p_at
  ) rem
  CROSS JOIN LATERAL unnest(rem.remaining) AS piece(r)
  WHERE s.package_id = p_package AND s.layer_id = p_layer AND s.approved_at <= p_at
$$;

-- Risk(T) of one layer: the union of flags raised at or before T and still
-- open at T (a flag resolved exactly at T is closed).
CREATE FUNCTION rt_open_risk(
  p_package integer, p_layer integer, p_at timestamptz DEFAULT 'infinity'
) RETURNS int4multirange
LANGUAGE sql STABLE AS $$
  SELECT coalesce(range_agg(f.chainage), '{}'::int4multirange)
  FROM risk_flag f
  WHERE f.package_id = p_package AND f.layer_id = p_layer
    AND f.raised_at <= p_at AND (f.resolved_at IS NULL OR f.resolved_at > p_at)
$$;

-- Certified(T) = Approved(T) - Risk(T). Lengths are never subtracted.
CREATE FUNCTION rt_certified(
  p_package integer, p_layer integer, p_at timestamptz DEFAULT 'infinity'
) RETURNS int4multirange
LANGUAGE sql STABLE AS $$
  SELECT rt_effective_approved(p_package, p_layer, p_at) - rt_open_risk(p_package, p_layer, p_at)
$$;

-- The current live range of one RFI (cascade.js liveRangeOf): an open RFI
-- (SUBMITTED / SCHEDULED / INSPECTED) its whole range; an APPROVED or
-- PARTLY_APPROVED RFI its approval segment minus that segment's revocations;
-- anything else (or an approved RFI whose segment is not written yet) empty.
CREATE FUNCTION rt_live_range(p_rfi uuid) RETURNS int4multirange
LANGUAGE sql STABLE AS $$
  SELECT coalesce((
    SELECT CASE
      WHEN r.status IN ('SUBMITTED', 'SCHEDULED', 'INSPECTED') THEN int4multirange(r.chainage)
      WHEN r.status IN ('APPROVED', 'PARTLY_APPROVED') THEN (
        SELECT int4multirange(s.chainage) - coalesce(
          (SELECT range_agg(v.chainage) FROM revocation v WHERE v.approval_segment_id = s.id),
          '{}'::int4multirange)
        FROM approval_segment s WHERE s.rfi_id = r.id)
      ELSE NULL
    END
    FROM rfi r WHERE r.id = p_rfi), '{}'::int4multirange)
$$;

-- The package invariants (ARCHITECTURE §11, invariants.js), current state:
--   I-Foundation  per live RFI X on a layer above the bottom:
--                 live(X) - Certified(lower layer) - open flags of X must be empty
--   I-Stack       per layer L above the bottom:
--                 Certified(L) - Certified(lower layer) must be empty
-- The lower layer is the previous one by layer.sequence. Returns one row per
-- breach (empty when the package is consistent).
CREATE FUNCTION rt_package_invariant_breaches(p_package integer)
RETURNS TABLE (invariant text, layer_id integer, rfi_id uuid, stretches int4multirange)
LANGUAGE sql STABLE AS $$
  WITH ordered AS (
    SELECT l.id, lag(l.id) OVER (ORDER BY l.sequence) AS lower_id FROM layer l
  ), cert AS (
    SELECT o.id, rt_certified(p_package, o.id) AS c FROM ordered o
  ), breaches AS (
    SELECT 'I-Foundation'::text AS inv, x.layer_id AS lid, x.id AS rid, u.uncovered AS s
    FROM rfi x
    JOIN ordered o ON o.id = x.layer_id AND o.lower_id IS NOT NULL
    JOIN cert lc ON lc.id = o.lower_id
    CROSS JOIN LATERAL (
      SELECT rt_live_range(x.id) - lc.c - coalesce(
        (SELECT range_agg(f.chainage) FROM risk_flag f WHERE f.rfi_id = x.id AND f.resolved_at IS NULL),
        '{}'::int4multirange) AS uncovered
    ) u
    WHERE x.package_id = p_package
      AND x.status IN ('SUBMITTED', 'SCHEDULED', 'INSPECTED', 'APPROVED', 'PARTLY_APPROVED')
      AND NOT isempty(u.uncovered)
    UNION ALL
    SELECT 'I-Stack'::text, o.id, NULL::uuid, uc.c - lc.c
    FROM ordered o
    JOIN cert uc ON uc.id = o.id
    JOIN cert lc ON lc.id = o.lower_id
    WHERE NOT isempty(uc.c - lc.c)
  )
  SELECT b.inv, b.lid, b.rid, b.s FROM breaches b ORDER BY b.inv, b.lid, b.rid
$$;

-- ============================================================================
-- DB7: package lock assertion
-- ============================================================================

-- RT001 unless this transaction holds the exclusive package advisory lock
-- pg_advisory_xact_lock(1, p_package). A two-key advisory lock appears in
-- pg_locks as classid = key1, objid = key2, objsubid = 2.
CREATE FUNCTION rt_assert_package_lock(p_package integer) RETURNS void
LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  IF p_package IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_locks l
    WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.granted
      AND l.mode = 'ExclusiveLock' AND l.classid = 1::oid AND l.objid = p_package::oid
      AND l.objsubid = 2
  ) THEN
    RAISE EXCEPTION 'DB7: package lock (1,%) is not held by this transaction', p_package
      USING ERRCODE = 'RT001', HINT = 'Coverage writes must run inside runPackageCommand.';
  END IF;
END
$$;

-- DB7 trigger (rfi, approval_segment, revocation, risk_flag, rfi_counter):
-- refuses the write without the package lock. It also marks the package's
-- commit-time invariant check (DB19) as pending again, see rt_trg_package_invariants.
CREATE FUNCTION rt_trg_package_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM rt_assert_package_lock(NEW.package_id);
  PERFORM set_config('roadtrack.invariants_ok_' || NEW.package_id, '', true);
  RETURN NEW;
END
$$;

-- ============================================================================
-- DB9: immutability
-- ============================================================================

-- Append-only tables (audit_log, approval_segment, revocation,
-- rfi_status_history, plan_entry) refuse UPDATE, DELETE and TRUNCATE; rfi,
-- risk_flag and plan refuse DELETE and TRUNCATE. Used by row and statement
-- triggers alike.
CREATE FUNCTION rt_trg_refuse_modification() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'DB9: % on % refused: the table keeps history and is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'RT010';
END
$$;

-- RFI identity never changes; the range changes only while the RFI is a DRAFT.
CREATE FUNCTION rt_trg_rfi_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.package_id, NEW.layer_id, NEW.serial, NEW.revision, NEW.parent_rfi_id,
      NEW.root_rfi_id, NEW.origin, NEW.origin_revocation_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.package_id, OLD.layer_id, OLD.serial, OLD.revision, OLD.parent_rfi_id,
      OLD.root_rfi_id, OLD.origin, OLD.origin_revocation_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'DB9: identity of RFI % (package, layer, serial, revision, tree, origin, creator) is immutable', OLD.id
      USING ERRCODE = 'RT012';
  END IF;
  IF (NEW.start_m, NEW.end_m) IS DISTINCT FROM (OLD.start_m, OLD.end_m) AND OLD.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'DB9: range of RFI % is frozen after DRAFT (status %)', OLD.id, OLD.status
      USING ERRCODE = 'RT012';
  END IF;
  RETURN NEW;
END
$$;

-- Risk-flag facts (who, what, where, when raised) never change; the
-- resolution columns are written once, from open to resolved.
CREATE FUNCTION rt_trg_flag_write_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.rfi_id, NEW.revocation_id, NEW.package_id, NEW.layer_id, NEW.start_m, NEW.end_m,
      NEW.raised_at)
     IS DISTINCT FROM
     (OLD.id, OLD.rfi_id, OLD.revocation_id, OLD.package_id, OLD.layer_id, OLD.start_m, OLD.end_m,
      OLD.raised_at) THEN
    RAISE EXCEPTION 'DB9: facts of risk flag % are immutable', OLD.id USING ERRCODE = 'RT011';
  END IF;
  IF OLD.resolution IS NOT NULL
     AND (NEW.resolved_at, NEW.resolved_by, NEW.resolution, NEW.resolution_note, NEW.resolution_revocation_id)
         IS DISTINCT FROM
         (OLD.resolved_at, OLD.resolved_by, OLD.resolution, OLD.resolution_note, OLD.resolution_revocation_id) THEN
    RAISE EXCEPTION 'DB9: risk flag % is already resolved (%); its resolution is write-once', OLD.id, OLD.resolution
      USING ERRCODE = 'RT011';
  END IF;
  RETURN NEW;
END
$$;

-- The global layer order is frozen once any RFI exists: no new or deleted
-- layer, no change of code or sequence (the name may still be corrected).
CREATE FUNCTION rt_trg_layer_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.id, NEW.code, NEW.sequence) IS NOT DISTINCT FROM (OLD.id, OLD.code, OLD.sequence) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM rfi) THEN
    RAISE EXCEPTION 'DB9: layer order is frozen once RFIs exist (% of layer refused)', TG_OP
      USING ERRCODE = 'RT013';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;

-- A company's kind (CONTRACTOR / CLIENT) never changes.
CREATE FUNCTION rt_trg_company_kind() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'DB9: kind of company % is immutable (% -> %)', OLD.id, OLD.kind, NEW.kind
      USING ERRCODE = 'RT013';
  END IF;
  RETURN NEW;
END
$$;

-- A plan is history: the only change allowed is deactivation (is_active
-- true -> false) when a newer version is uploaded.
CREATE FUNCTION rt_trg_plan_deactivate_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.package_id, NEW.version, NEW.uploaded_by, NEW.uploaded_at)
       IS DISTINCT FROM (OLD.id, OLD.package_id, OLD.version, OLD.uploaded_by, OLD.uploaded_at)
     OR (NEW.is_active AND NOT OLD.is_active) THEN
    RAISE EXCEPTION 'DB9: plan % may only be deactivated', OLD.id USING ERRCODE = 'RT010';
  END IF;
  RETURN NEW;
END
$$;

-- ============================================================================
-- DB16: RFI status rules
-- ============================================================================

-- Insert: status DRAFT, version 0. Update: version = OLD.version + 1 on
-- every update (optimistic concurrency), status changes only along §7.
-- An insert or status change needs the command context (RT008), which the
-- status-history trigger records.
CREATE FUNCTION rt_trg_rfi_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'DRAFT' OR NEW.version IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'DB16: a new RFI is inserted as DRAFT with version 0 (got % / %)', NEW.status, NEW.version
        USING ERRCODE = 'RT006';
    END IF;
    PERFORM rt_command_actor();
    PERFORM rt_command_at();
    RETURN NEW;
  END IF;

  IF NEW.version IS DISTINCT FROM OLD.version + 1 THEN
    RAISE EXCEPTION 'DB16: update of RFI % must set version = % (got %)', OLD.id, OLD.version + 1, NEW.version
      USING ERRCODE = 'RT006';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT coalesce(rt_status_transition_allowed(OLD.status, NEW.status), false) THEN
      RAISE EXCEPTION 'DB16: RFI % cannot go from % to %', OLD.id, OLD.status, NEW.status
        USING ERRCODE = 'RT006';
    END IF;
    PERFORM rt_command_actor();
    PERFORM rt_command_at();
  END IF;
  RETURN NEW;
END
$$;

-- ============================================================================
-- DB3: containment and relationships
-- ============================================================================

-- RFI insert and DRAFT range edit:
--   * the range lies inside its package;
--   * a revision (child) has its parent's package, layer and serial, the
--     parent's root, lies inside its parent, and (insert) takes revision =
--     highest revision in the tree + 1;
--   * REJECTION_REVISION: the parent is REJECTED (insert);
--   * PARTIAL_LEFTOVER: the parent is PARTLY_APPROVED with a segment (insert)
--     and the child does not overlap the approved part;
--   * REVOCATION_REWORK: the revocation belongs to the parent's segment and
--     the child lies inside the revoked range.
-- Parent-status rules apply only at insert: the parent may move on later
-- (e.g. PARTLY_APPROVED -> REVOKED) while the child is still being edited.
CREATE FUNCTION rt_trg_rfi_shape() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r       int4range := rt_range(NEW.start_m, NEW.end_m);
  pkg     package%ROWTYPE;
  parent  rfi%ROWTYPE;
  seg     approval_segment%ROWTYPE;
  rev     revocation%ROWTYPE;
  max_rev integer;
BEGIN
  IF r IS NULL THEN
    RETURN NEW; -- rfi_range_ck reports it
  END IF;
  SELECT * INTO pkg FROM package WHERE id = NEW.package_id;
  IF NOT FOUND THEN
    RETURN NEW; -- rfi_package_id_fkey reports it
  END IF;
  IF NOT r <@ int4range(pkg.start_m, pkg.end_m, '[)') THEN
    RAISE EXCEPTION 'DB3: RFI range % lies outside package % %', r, pkg.id, int4range(pkg.start_m, pkg.end_m, '[)')
      USING ERRCODE = 'RT004';
  END IF;

  IF NEW.parent_rfi_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO parent FROM rfi WHERE id = NEW.parent_rfi_id;
  IF NOT FOUND THEN
    RETURN NEW; -- rfi_parent_rfi_id_fkey reports it
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF (NEW.package_id, NEW.layer_id, NEW.serial) IS DISTINCT FROM (parent.package_id, parent.layer_id, parent.serial) THEN
      RAISE EXCEPTION 'DB3: revision must keep its parent''s package, layer and serial (parent %)', parent.id
        USING ERRCODE = 'RT005';
    END IF;
    IF NEW.root_rfi_id IS DISTINCT FROM parent.root_rfi_id THEN
      RAISE EXCEPTION 'DB3: revision root % differs from its parent''s root %', NEW.root_rfi_id, parent.root_rfi_id
        USING ERRCODE = 'RT005';
    END IF;
    SELECT max(t.revision) INTO max_rev FROM rfi t WHERE t.root_rfi_id = parent.root_rfi_id;
    IF NEW.revision IS DISTINCT FROM max_rev + 1 THEN
      RAISE EXCEPTION 'DB3: revision number must be % (highest in the tree + 1), got %', max_rev + 1, NEW.revision
        USING ERRCODE = 'RT005';
    END IF;
    IF NEW.origin = 'REJECTION_REVISION' AND parent.status <> 'REJECTED' THEN
      RAISE EXCEPTION 'DB3: a rejection revision needs a REJECTED parent (parent % is %)', parent.id, parent.status
        USING ERRCODE = 'RT005';
    END IF;
  END IF;

  IF NOT r <@ parent.chainage THEN
    RAISE EXCEPTION 'DB3: revision range % lies outside its parent % range %', r, parent.id, parent.chainage
      USING ERRCODE = 'RT004';
  END IF;

  IF NEW.origin = 'PARTIAL_LEFTOVER' THEN
    SELECT * INTO seg FROM approval_segment WHERE rfi_id = parent.id;
    IF TG_OP = 'INSERT' AND (parent.status <> 'PARTLY_APPROVED' OR NOT FOUND) THEN
      RAISE EXCEPTION 'DB3: a partial leftover needs a PARTLY_APPROVED parent with an approval segment (parent % is %)', parent.id, parent.status
        USING ERRCODE = 'RT005';
    END IF;
    IF FOUND AND r && seg.chainage THEN
      RAISE EXCEPTION 'DB3: partial leftover % overlaps the approved part % of its parent', r, seg.chainage
        USING ERRCODE = 'RT004';
    END IF;
  ELSIF NEW.origin = 'REVOCATION_REWORK' AND NEW.origin_revocation_id IS NOT NULL THEN
    SELECT * INTO rev FROM revocation WHERE id = NEW.origin_revocation_id;
    IF NOT FOUND THEN
      RETURN NEW; -- rfi_origin_revocation_id_fkey reports it
    END IF;
    IF NOT EXISTS (SELECT 1 FROM approval_segment s WHERE s.id = rev.approval_segment_id AND s.rfi_id = parent.id) THEN
      RAISE EXCEPTION 'DB3: rework revocation % does not revoke the parent % approval', rev.id, parent.id
        USING ERRCODE = 'RT005';
    END IF;
    IF NOT r <@ rev.chainage THEN
      RAISE EXCEPTION 'DB3: rework range % lies outside its revocation range %', r, rev.chainage
        USING ERRCODE = 'RT004';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- Approval segment insert: same package and layer as its RFI, inside the
-- RFI's range, approved by an ENGINEER assigned to the package.
CREATE FUNCTION rt_trg_segment_shape() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r int4range := rt_range(NEW.start_m, NEW.end_m);
  x rfi%ROWTYPE;
BEGIN
  IF r IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO x FROM rfi WHERE id = NEW.rfi_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF (NEW.package_id, NEW.layer_id) IS DISTINCT FROM (x.package_id, x.layer_id) THEN
    RAISE EXCEPTION 'DB3: approval segment package/layer (%/%) differ from its RFI (%/%)', NEW.package_id, NEW.layer_id, x.package_id, x.layer_id
      USING ERRCODE = 'RT005';
  END IF;
  IF NOT r <@ x.chainage THEN
    RAISE EXCEPTION 'DB3: approval segment % lies outside its RFI range %', r, x.chainage
      USING ERRCODE = 'RT004';
  END IF;
  PERFORM rt_require_assigned_engineer(NEW.approved_by, NEW.package_id, 'approver');
  RETURN NEW;
END
$$;

-- Revocation insert: same package and layer as its segment, inside the
-- segment, not before the approval, by an assigned ENGINEER. A
-- FLAG_RESOLUTION revocation needs its source flag open, on the segment's
-- RFI, raised no later than the revocation, and lies inside the flag.
CREATE FUNCTION rt_trg_revocation_shape() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r   int4range := rt_range(NEW.start_m, NEW.end_m);
  seg approval_segment%ROWTYPE;
  f   risk_flag%ROWTYPE;
BEGIN
  IF r IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO seg FROM approval_segment WHERE id = NEW.approval_segment_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF (NEW.package_id, NEW.layer_id) IS DISTINCT FROM (seg.package_id, seg.layer_id) THEN
    RAISE EXCEPTION 'DB3: revocation package/layer (%/%) differ from its approval segment (%/%)', NEW.package_id, NEW.layer_id, seg.package_id, seg.layer_id
      USING ERRCODE = 'RT005';
  END IF;
  IF NOT r <@ seg.chainage THEN
    RAISE EXCEPTION 'DB3: revocation % lies outside its approval segment %', r, seg.chainage
      USING ERRCODE = 'RT004';
  END IF;
  IF NEW.revoked_at < seg.approved_at THEN
    RAISE EXCEPTION 'DB3: revocation at % precedes the approval at %', NEW.revoked_at, seg.approved_at
      USING ERRCODE = 'RT005';
  END IF;
  PERFORM rt_require_assigned_engineer(NEW.revoked_by, NEW.package_id, 'revoker');

  IF NEW.source = 'FLAG_RESOLUTION' AND NEW.source_flag_id IS NOT NULL THEN
    SELECT * INTO f FROM risk_flag WHERE id = NEW.source_flag_id;
    IF NOT FOUND THEN
      RETURN NEW;
    END IF;
    IF f.resolution IS NOT NULL THEN
      RAISE EXCEPTION 'DB3: source flag % is not open (%)', f.id, f.resolution USING ERRCODE = 'RT005';
    END IF;
    IF f.rfi_id <> seg.rfi_id THEN
      RAISE EXCEPTION 'DB3: source flag % does not belong to the revoked RFI %', f.id, seg.rfi_id
        USING ERRCODE = 'RT005';
    END IF;
    IF NEW.revoked_at < f.raised_at THEN
      RAISE EXCEPTION 'DB3: revocation at % precedes its source flag raised at %', NEW.revoked_at, f.raised_at
        USING ERRCODE = 'RT005';
    END IF;
    IF NOT r <@ f.chainage THEN
      RAISE EXCEPTION 'DB3: flag-resolution revocation % lies outside its source flag %', r, f.chainage
        USING ERRCODE = 'RT004';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- Risk flag insert: the flag is the flagged RFI's (package, layer); its
-- revocation is in the same package on a LOWER layer; it lies inside the
-- revocation and inside the RFI's live range at this moment (so only live
-- RFIs are flagged and a flag never covers non-live metres, DEC-11); it is
-- raised at the revocation time and inserted open.
CREATE FUNCTION rt_trg_flag_shape() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r    int4range := rt_range(NEW.start_m, NEW.end_m);
  x    rfi%ROWTYPE;
  v    revocation%ROWTYPE;
  live int4multirange;
BEGIN
  IF r IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO x FROM rfi WHERE id = NEW.rfi_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v FROM revocation WHERE id = NEW.revocation_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF (NEW.package_id, NEW.layer_id) IS DISTINCT FROM (x.package_id, x.layer_id) THEN
    RAISE EXCEPTION 'DB3: flag package/layer (%/%) differ from its RFI (%/%)', NEW.package_id, NEW.layer_id, x.package_id, x.layer_id
      USING ERRCODE = 'RT005';
  END IF;
  IF v.package_id <> x.package_id THEN
    RAISE EXCEPTION 'DB3: flag revocation % belongs to package %, the RFI to %', v.id, v.package_id, x.package_id
      USING ERRCODE = 'RT005';
  END IF;
  IF (SELECT sequence FROM layer WHERE id = x.layer_id) <= (SELECT sequence FROM layer WHERE id = v.layer_id) THEN
    RAISE EXCEPTION 'DB3: flagged RFI % is not on a layer above the revoked layer', x.id
      USING ERRCODE = 'RT005';
  END IF;
  IF NOT r <@ v.chainage THEN
    RAISE EXCEPTION 'DB3: flag % lies outside its revocation %', r, v.chainage USING ERRCODE = 'RT004';
  END IF;
  live := rt_live_range(x.id);
  IF NOT int4multirange(r) <@ live THEN
    RAISE EXCEPTION 'DB3: flag % lies outside the live range % of RFI % (%)', r, live, x.id, x.status
      USING ERRCODE = 'RT004';
  END IF;
  IF NEW.raised_at IS DISTINCT FROM v.revoked_at THEN
    RAISE EXCEPTION 'DB3: flag raised at % must equal its revocation time %', NEW.raised_at, v.revoked_at
      USING ERRCODE = 'RT005';
  END IF;
  IF NEW.resolution IS NOT NULL OR NEW.resolved_at IS NOT NULL OR NEW.resolved_by IS NOT NULL
     OR NEW.resolution_note IS NOT NULL OR NEW.resolution_revocation_id IS NOT NULL THEN
    RAISE EXCEPTION 'DB3: a risk flag is inserted open; it is resolved later by an update'
      USING ERRCODE = 'RT005';
  END IF;
  RETURN NEW;
END
$$;

-- Risk flag resolution: CLEARED and REVOKED are decided by an assigned
-- ENGINEER; REVOKED points at a FLAG_RESOLUTION revocation of this flag.
-- (SUPERSEDED is automatic; resolved_by may be empty.)
CREATE FUNCTION rt_trg_flag_resolution() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.resolution IS NOT NULL OR NEW.resolution IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.resolution IN ('CLEARED', 'REVOKED') THEN
    PERFORM rt_require_assigned_engineer(NEW.resolved_by, NEW.package_id, 'flag resolver');
  END IF;
  IF NEW.resolution = 'REVOKED' AND NEW.resolution_revocation_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM revocation v WHERE v.id = NEW.resolution_revocation_id)
     AND NOT EXISTS (SELECT 1 FROM revocation v WHERE v.id = NEW.resolution_revocation_id AND v.source_flag_id = NEW.id) THEN
    RAISE EXCEPTION 'DB3: resolution revocation % was not made for flag %', NEW.resolution_revocation_id, NEW.id
      USING ERRCODE = 'RT005';
  END IF;
  RETURN NEW;
END
$$;

-- Package: the contractor company is a CONTRACTOR.
CREATE FUNCTION rt_trg_package_contractor() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM company c WHERE c.id = NEW.contractor_company_id AND c.kind <> 'CONTRACTOR') THEN
    RAISE EXCEPTION 'DB3: package contractor company % is not a CONTRACTOR', NEW.contractor_company_id
      USING ERRCODE = 'RT005';
  END IF;
  RETURN NEW;
END
$$;

-- User: a CONTRACTOR belongs to a CONTRACTOR company; an engineer assigned
-- to packages keeps the ENGINEER role until unassigned.
CREATE FUNCTION rt_trg_user_role() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role = 'CONTRACTOR'
     AND EXISTS (SELECT 1 FROM company c WHERE c.id = NEW.company_id AND c.kind <> 'CONTRACTOR') THEN
    RAISE EXCEPTION 'DB3: contractor user % must belong to a CONTRACTOR company', NEW.email
      USING ERRCODE = 'RT005';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.role = 'ENGINEER' AND NEW.role <> 'ENGINEER'
     AND EXISTS (SELECT 1 FROM package_engineer pe WHERE pe.user_id = OLD.id) THEN
    RAISE EXCEPTION 'DB3: user % is assigned to packages; unassign before changing the ENGINEER role', OLD.email
      USING ERRCODE = 'RT005';
  END IF;
  RETURN NEW;
END
$$;

-- Package engineer assignment: the user has the ENGINEER role.
CREATE FUNCTION rt_trg_package_engineer_role() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.user_id AND u.role <> 'ENGINEER') THEN
    RAISE EXCEPTION 'DB3: user % assigned to package % is not an ENGINEER', NEW.user_id, NEW.package_id
      USING ERRCODE = 'RT005';
  END IF;
  RETURN NEW;
END
$$;

-- ============================================================================
-- DB5 / DB6: no overlap with effective approved coverage
-- ============================================================================

-- DB5 (approval_segment insert): a new approval never overlaps the
-- effective approved coverage of its layer (revoked metres are free again).
CREATE FUNCTION rt_trg_segment_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r       int4range := rt_range(NEW.start_m, NEW.end_m);
  overlap int4multirange;
BEGIN
  IF r IS NULL THEN
    RETURN NEW;
  END IF;
  overlap := int4multirange(r) * rt_effective_approved(NEW.package_id, NEW.layer_id);
  IF NOT isempty(overlap) THEN
    RAISE EXCEPTION 'DB5: approval % overlaps effective approved coverage % of layer % in package %', r, overlap, NEW.layer_id, NEW.package_id
      USING ERRCODE = 'RT002';
  END IF;
  RETURN NEW;
END
$$;

-- DB6 (rfi becoming SUBMITTED): an open RFI never overlaps the effective
-- approved coverage of its layer.
CREATE FUNCTION rt_trg_submit_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r       int4range := rt_range(NEW.start_m, NEW.end_m);
  overlap int4multirange;
BEGIN
  IF r IS NULL THEN
    RETURN NEW;
  END IF;
  overlap := int4multirange(r) * rt_effective_approved(NEW.package_id, NEW.layer_id);
  IF NOT isempty(overlap) THEN
    RAISE EXCEPTION 'DB6: submitted RFI % range % overlaps effective approved coverage % of layer % in package %', NEW.id, r, overlap, NEW.layer_id, NEW.package_id
      USING ERRCODE = 'RT003';
  END IF;
  RETURN NEW;
END
$$;

-- ============================================================================
-- DB17: RFI status history (DEC-07)
-- ============================================================================

-- After an RFI insert or status change: one history row stamped with the
-- command clock and actor (not now()), so past statuses can be replayed at
-- the same instants as the facts. History never goes backwards for one RFI.
CREATE FUNCTION rt_trg_rfi_history() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_at    timestamptz := rt_command_at()::timestamptz(3);
  v_actor uuid := rt_command_actor();
  v_from  rfi_status;
  v_prev  timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_from := OLD.status;
  END IF;
  SELECT max(h.changed_at) INTO v_prev FROM rfi_status_history h WHERE h.rfi_id = NEW.id;
  IF v_prev IS NOT NULL AND v_at < v_prev THEN
    RAISE EXCEPTION 'DB17: status change of RFI % at % is earlier than its previous change at %', NEW.id, v_at, v_prev
      USING ERRCODE = 'RT005';
  END IF;
  INSERT INTO rfi_status_history (rfi_id, package_id, from_status, to_status, changed_at, changed_by, request_id)
  VALUES (NEW.id, NEW.package_id, v_from, NEW.status, v_at, v_actor,
          nullif(current_setting('roadtrack.request_id', true), ''));
  RETURN NULL;
END
$$;

-- ============================================================================
-- DB18: RFI status consistent with its approval facts (deferred, at commit)
-- ============================================================================

-- APPROVED        => a segment equal to the RFI range, no revocations
-- PARTLY_APPROVED => a segment, (segment <> RFI range OR revocations exist),
--                    and something still approved
-- REVOKED         => a segment, nothing approved remains
-- any other       => no segment
CREATE FUNCTION rt_assert_approval_state(p_rfi uuid) RETURNS void
LANGUAGE plpgsql STABLE AS $$
DECLARE
  x       rfi%ROWTYPE;
  seg     approval_segment%ROWTYPE;
  has_seg boolean;
  revoked int4multirange := '{}';
  eff     int4multirange := '{}';
  ok      boolean;
BEGIN
  SELECT * INTO x FROM rfi WHERE id = p_rfi;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT * INTO seg FROM approval_segment WHERE rfi_id = p_rfi;
  has_seg := FOUND;
  IF has_seg THEN
    SELECT coalesce(range_agg(v.chainage), '{}'::int4multirange) INTO revoked
    FROM revocation v WHERE v.approval_segment_id = seg.id;
    eff := int4multirange(seg.chainage) - revoked;
  END IF;
  ok := CASE x.status
    WHEN 'APPROVED' THEN has_seg AND seg.chainage = x.chainage AND isempty(revoked)
    WHEN 'PARTLY_APPROVED' THEN has_seg AND (seg.chainage <> x.chainage OR NOT isempty(revoked)) AND NOT isempty(eff)
    WHEN 'REVOKED' THEN has_seg AND isempty(eff)
    ELSE NOT has_seg
  END;
  IF NOT ok THEN
    RAISE EXCEPTION 'DB18: RFI % is % but its approval facts disagree (segment %, effective %)', x.id, x.status,
      CASE WHEN has_seg THEN seg.chainage::text ELSE 'none' END, eff
      USING ERRCODE = 'RT009';
  END IF;
END
$$;

CREATE FUNCTION rt_trg_approval_state() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'rfi' THEN
    PERFORM rt_assert_approval_state(NEW.id);
  ELSIF TG_TABLE_NAME = 'approval_segment' THEN
    PERFORM rt_assert_approval_state(NEW.rfi_id);
  ELSE
    PERFORM rt_assert_approval_state((SELECT s.rfi_id FROM approval_segment s WHERE s.id = NEW.approval_segment_id));
  END IF;
  RETURN NULL;
END
$$;

-- ============================================================================
-- DB19: package invariants (deferred, at commit)
-- ============================================================================

-- At commit, rt_package_invariant_breaches(pkg) must be empty (I-Foundation,
-- I-Stack). Every write of a package queues one deferred event; the first
-- check that passes records 'roadtrack.invariants_ok_<pkg>' (transaction-
-- local) so the remaining events of the same commit are skipped. Any later
-- write clears the mark again (rt_trg_package_lock), so a check is never
-- skipped after a change, even with SET CONSTRAINTS ... IMMEDIATE.
CREATE FUNCTION rt_trg_package_invariants() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  k text := 'roadtrack.invariants_ok_' || NEW.package_id;
  b record;
  n integer;
BEGIN
  IF current_setting(k, true) = 'yes' THEN
    RETURN NULL;
  END IF;
  SELECT count(*) INTO n FROM rt_package_invariant_breaches(NEW.package_id);
  IF n > 0 THEN
    SELECT * INTO b FROM rt_package_invariant_breaches(NEW.package_id) LIMIT 1;
    RAISE EXCEPTION 'DB19: package % breaches % on layer % (RFI %) at %; % breach(es) in total',
      NEW.package_id, b.invariant, b.layer_id, coalesce(b.rfi_id::text, '-'), b.stretches, n
      USING ERRCODE = 'RT007';
  END IF;
  PERFORM set_config(k, 'yes', true);
  RETURN NULL;
END
$$;

-- ============================================================================
-- Triggers
-- ============================================================================

-- rfi
CREATE TRIGGER rt_00_lock BEFORE INSERT OR UPDATE ON rfi
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_lock();
CREATE TRIGGER rt_10_identity BEFORE UPDATE ON rfi
  FOR EACH ROW EXECUTE FUNCTION rt_trg_rfi_identity();
CREATE TRIGGER rt_10_no_delete BEFORE DELETE ON rfi
  FOR EACH ROW EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_10_no_truncate BEFORE TRUNCATE ON rfi
  FOR EACH STATEMENT EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_20_status BEFORE INSERT OR UPDATE ON rfi
  FOR EACH ROW EXECUTE FUNCTION rt_trg_rfi_status();
CREATE TRIGGER rt_30_shape BEFORE INSERT ON rfi
  FOR EACH ROW EXECUTE FUNCTION rt_trg_rfi_shape();
CREATE TRIGGER rt_30_shape_range BEFORE UPDATE OF start_m, end_m ON rfi
  FOR EACH ROW WHEN ((OLD.start_m, OLD.end_m) IS DISTINCT FROM (NEW.start_m, NEW.end_m))
  EXECUTE FUNCTION rt_trg_rfi_shape();
CREATE TRIGGER rt_40_submit_overlap BEFORE UPDATE OF status ON rfi
  FOR EACH ROW WHEN (NEW.status = 'SUBMITTED' AND OLD.status IS DISTINCT FROM 'SUBMITTED')
  EXECUTE FUNCTION rt_trg_submit_no_overlap();
CREATE TRIGGER rt_50_history_insert AFTER INSERT ON rfi
  FOR EACH ROW EXECUTE FUNCTION rt_trg_rfi_history();
CREATE TRIGGER rt_50_history_status AFTER UPDATE OF status ON rfi
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION rt_trg_rfi_history();
CREATE CONSTRAINT TRIGGER rt_90_approval_state AFTER INSERT OR UPDATE OF status ON rfi
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION rt_trg_approval_state();
CREATE CONSTRAINT TRIGGER rt_95_invariants AFTER INSERT OR UPDATE ON rfi
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_invariants();

-- approval_segment (append-only)
CREATE TRIGGER rt_00_lock BEFORE INSERT OR UPDATE ON approval_segment
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_lock();
CREATE TRIGGER rt_10_append_only BEFORE UPDATE OR DELETE ON approval_segment
  FOR EACH ROW EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_10_no_truncate BEFORE TRUNCATE ON approval_segment
  FOR EACH STATEMENT EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_30_shape BEFORE INSERT ON approval_segment
  FOR EACH ROW EXECUTE FUNCTION rt_trg_segment_shape();
CREATE TRIGGER rt_40_no_overlap BEFORE INSERT ON approval_segment
  FOR EACH ROW EXECUTE FUNCTION rt_trg_segment_no_overlap();
CREATE CONSTRAINT TRIGGER rt_90_approval_state AFTER INSERT ON approval_segment
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION rt_trg_approval_state();
CREATE CONSTRAINT TRIGGER rt_95_invariants AFTER INSERT ON approval_segment
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_invariants();

-- revocation (append-only)
CREATE TRIGGER rt_00_lock BEFORE INSERT OR UPDATE ON revocation
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_lock();
CREATE TRIGGER rt_10_append_only BEFORE UPDATE OR DELETE ON revocation
  FOR EACH ROW EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_10_no_truncate BEFORE TRUNCATE ON revocation
  FOR EACH STATEMENT EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_30_shape BEFORE INSERT ON revocation
  FOR EACH ROW EXECUTE FUNCTION rt_trg_revocation_shape();
CREATE CONSTRAINT TRIGGER rt_90_approval_state AFTER INSERT ON revocation
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION rt_trg_approval_state();
CREATE CONSTRAINT TRIGGER rt_95_invariants AFTER INSERT ON revocation
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_invariants();

-- risk_flag (facts immutable, resolution write-once, never deleted)
CREATE TRIGGER rt_00_lock BEFORE INSERT OR UPDATE ON risk_flag
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_lock();
CREATE TRIGGER rt_10_write_once BEFORE UPDATE ON risk_flag
  FOR EACH ROW EXECUTE FUNCTION rt_trg_flag_write_once();
CREATE TRIGGER rt_10_no_delete BEFORE DELETE ON risk_flag
  FOR EACH ROW EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_10_no_truncate BEFORE TRUNCATE ON risk_flag
  FOR EACH STATEMENT EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_30_shape BEFORE INSERT ON risk_flag
  FOR EACH ROW EXECUTE FUNCTION rt_trg_flag_shape();
CREATE TRIGGER rt_30_resolution BEFORE UPDATE ON risk_flag
  FOR EACH ROW EXECUTE FUNCTION rt_trg_flag_resolution();
CREATE CONSTRAINT TRIGGER rt_95_invariants AFTER INSERT OR UPDATE ON risk_flag
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_invariants();

-- rfi_counter (serial allocation happens under the package lock)
CREATE TRIGGER rt_00_lock BEFORE INSERT OR UPDATE ON rfi_counter
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_lock();

-- other append-only tables
CREATE TRIGGER rt_10_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_10_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_10_append_only BEFORE UPDATE OR DELETE ON rfi_status_history
  FOR EACH ROW EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_10_no_truncate BEFORE TRUNCATE ON rfi_status_history
  FOR EACH STATEMENT EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_10_append_only BEFORE UPDATE OR DELETE ON plan_entry
  FOR EACH ROW EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_10_no_truncate BEFORE TRUNCATE ON plan_entry
  FOR EACH STATEMENT EXECUTE FUNCTION rt_trg_refuse_modification();

-- plan (only deactivation)
CREATE TRIGGER rt_10_deactivate_only BEFORE UPDATE ON plan
  FOR EACH ROW EXECUTE FUNCTION rt_trg_plan_deactivate_only();
CREATE TRIGGER rt_10_no_delete BEFORE DELETE ON plan
  FOR EACH ROW EXECUTE FUNCTION rt_trg_refuse_modification();
CREATE TRIGGER rt_10_no_truncate BEFORE TRUNCATE ON plan
  FOR EACH STATEMENT EXECUTE FUNCTION rt_trg_refuse_modification();

-- reference data
CREATE TRIGGER rt_10_layer_frozen BEFORE INSERT OR UPDATE OR DELETE ON layer
  FOR EACH ROW EXECUTE FUNCTION rt_trg_layer_frozen();
CREATE TRIGGER rt_10_kind_immutable BEFORE UPDATE ON company
  FOR EACH ROW EXECUTE FUNCTION rt_trg_company_kind();
CREATE TRIGGER rt_30_contractor BEFORE INSERT OR UPDATE OF contractor_company_id ON package
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_contractor();
CREATE TRIGGER rt_30_role BEFORE INSERT OR UPDATE ON app_user
  FOR EACH ROW EXECUTE FUNCTION rt_trg_user_role();
CREATE TRIGGER rt_30_role BEFORE INSERT OR UPDATE ON package_engineer
  FOR EACH ROW EXECUTE FUNCTION rt_trg_package_engineer_role();
