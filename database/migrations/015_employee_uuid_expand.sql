-- =============================================================================
-- 015_employee_uuid_expand.sql  -  EXPAND phase of the employee BIGINT -> UUID migration
--
-- Adds the UUID representation NEXT TO the existing BIGINT ids. The old application keeps working
-- unchanged after this migration commits. Nothing is removed, renamed or rewritten.
--
--   employees.employee_uuid          uuid, nullable now (016 backfills it and makes it NOT NULL);
--                                    DEFAULT gen_random_uuid(), so employees created from now on get one
--   employees.manager_employee_uuid  uuid, nullable
--   call_recordings.employee_uuid    uuid, nullable now (016 makes it NOT NULL)
--   unique keys, composite same-organization foreign keys (NOT VALID until 016) and indexes for them
--   BEFORE ROW triggers (database/uuid_migration/sync_pre_cutover.sql) that complete the missing half
--   of every write, so an old-application write (BIGINT only) or a new one (UUID only) stays valid.
--
-- Cost: ADD COLUMN without a default and SET DEFAULT are metadata-only (no table rewrite, no
-- backfill, no trigger fires). The UNIQUE constraints and indexes scan each table once under a
-- SHARE lock (writes wait briefly). Everything runs with lock_timeout, so it fails instead of
-- queueing behind a long query.
--
-- Run ONCE, as the OWNER of employees and call_recordings, from any folder (the include path is
-- relative to this file):
--   psql -X -v ON_ERROR_STOP=1 --single-transaction -h localhost -p 5432 -U <owner> -d <database> \
--        -f database/migrations/015_employee_uuid_expand.sql
-- Exit code 0 = applied. Any failure rolls the whole file back. Roll back later with
-- database/uuid_migration/rollback_015_016.sql (before 017 only).
-- =============================================================================

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- -----------------------------------------------------------------------------
-- Guard: the expected pre-state, ownership, and no unexpected triggers
-- -----------------------------------------------------------------------------
DO $guard$
DECLARE
    v_missing text;
BEGIN
    IF to_regclass('public.employees') IS NULL OR to_regclass('public.call_recordings') IS NULL THEN
        RAISE EXCEPTION '015 REFUSED: employees or call_recordings is missing';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND NOT attisdropped
                  AND attname IN ('employee_uuid', 'manager_employee_uuid', 'legacy_employee_id', 'legacy_manager_employee_id'))
       OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.call_recordings'::regclass AND NOT attisdropped
                  AND attname IN ('employee_uuid', 'legacy_employee_id')) THEN
        RAISE EXCEPTION '015 REFUSED: already applied (or 017 was applied)';
    END IF;
    IF (SELECT atttypid FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'employee_id') <> 'bigint'::regtype
       OR (SELECT atttypid FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'manager_employee_id') <> 'bigint'::regtype
       OR (SELECT atttypid FROM pg_attribute WHERE attrelid = 'public.call_recordings'::regclass AND attname = 'employee_id') <> 'bigint'::regtype THEN
        RAISE EXCEPTION '015 REFUSED: the three employee id columns are not BIGINT as expected';
    END IF;
    IF NOT (pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.employees'::regclass), 'USAGE')
        AND pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.call_recordings'::regclass), 'USAGE')) THEN
        RAISE EXCEPTION '015 REFUSED: run as the owner of employees and call_recordings';
    END IF;
    SELECT string_agg(e.name, ', ') INTO v_missing
      FROM (VALUES ('public.employees', 'uq_employees_id_org'),
                   ('public.employees', 'fk_employees_manager_same_org'),
                   ('public.employees', 'chk_employees_not_own_manager'),
                   ('public.call_recordings', 'fk_call_recordings_employee_same_org')) AS e(rel, name)
     WHERE NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = e.rel::regclass AND c.conname = e.name);
    IF v_missing IS NOT NULL THEN
        RAISE EXCEPTION '015 REFUSED: expected constraint(s) missing: %', v_missing;
    END IF;
    -- exactly the two known updated_at triggers may exist on these tables (internal RI triggers excluded)
    IF (SELECT count(*) FROM pg_trigger
         WHERE NOT tgisinternal AND tgrelid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)) <> 2
       OR (SELECT count(*) FROM pg_trigger
         WHERE NOT tgisinternal AND tgenabled = 'O'
           AND tgname IN ('trg_employees_set_updated_at', 'trg_call_recordings_set_updated_at')) <> 2 THEN
        RAISE EXCEPTION '015 REFUSED: unexpected triggers on employees or call_recordings';
    END IF;
END
$guard$;

-- -----------------------------------------------------------------------------
-- 1. New columns (metadata-only: no rewrite, existing rows stay NULL until 016)
-- -----------------------------------------------------------------------------
ALTER TABLE public.employees
    ADD COLUMN employee_uuid         uuid,
    ADD COLUMN manager_employee_uuid uuid;
ALTER TABLE public.employees ALTER COLUMN employee_uuid SET DEFAULT gen_random_uuid();
ALTER TABLE public.call_recordings ADD COLUMN employee_uuid uuid;

-- -----------------------------------------------------------------------------
-- 2. Keys. UNIQUE allows several NULLs, so these hold while 016 has not run yet.
-- -----------------------------------------------------------------------------
ALTER TABLE public.employees
    ADD CONSTRAINT uq_employees_uuid     UNIQUE (employee_uuid),
    ADD CONSTRAINT uq_employees_uuid_org UNIQUE (employee_uuid, organization_id),
    ADD CONSTRAINT chk_employees_not_own_manager_uuid
        CHECK (manager_employee_uuid IS NULL OR manager_employee_uuid <> employee_uuid);

-- -----------------------------------------------------------------------------
-- 3. Synchronization triggers: old-application writes (BIGINT only) stay valid from this commit on
-- -----------------------------------------------------------------------------
\ir ../uuid_migration/sync_pre_cutover.sql

-- -----------------------------------------------------------------------------
-- 4. Same-organization foreign keys on the UUIDs (enforced for new rows now, validated in 016)
--    and the indexes that serve them. ON DELETE RESTRICT, like the BIGINT keys.
-- -----------------------------------------------------------------------------
ALTER TABLE public.employees
    ADD CONSTRAINT fk_employees_manager_uuid_same_org
    FOREIGN KEY (manager_employee_uuid, organization_id)
    REFERENCES public.employees (employee_uuid, organization_id)
    ON DELETE RESTRICT NOT VALID;
ALTER TABLE public.call_recordings
    ADD CONSTRAINT fk_call_recordings_employee_uuid_same_org
    FOREIGN KEY (employee_uuid, organization_id)
    REFERENCES public.employees (employee_uuid, organization_id)
    ON DELETE RESTRICT NOT VALID;

CREATE INDEX idx_employees_org_manager_uuid
    ON public.employees (organization_id, manager_employee_uuid)
    WHERE manager_employee_uuid IS NOT NULL;
CREATE INDEX idx_call_recordings_org_employee_uuid_date
    ON public.call_recordings (organization_id, employee_uuid, recording_date DESC, recording_id DESC);

-- -----------------------------------------------------------------------------
-- 5. Post-conditions (any failure aborts the file, so nothing is applied)
-- -----------------------------------------------------------------------------
DO $final$
BEGIN
    IF (SELECT count(*) FROM pg_class
         WHERE oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)
           AND relrowsecurity AND relforcerowsecurity) <> 2 THEN
        RAISE EXCEPTION '015 FAILED: row-level security is not enabled and forced on both tables';
    END IF;
    IF (SELECT count(*) FROM pg_trigger
         WHERE NOT tgisinternal AND tgenabled = 'O'
           AND tgname IN ('trg_employees_set_updated_at', 'trg_call_recordings_set_updated_at', 'trg_employees_protect_uuid',
                          'trg_employees_sync_manager_link', 'trg_call_recordings_sync_employee_link')) <> 5 THEN
        RAISE EXCEPTION '015 FAILED: a trigger is missing or disabled';
    END IF;
    IF (SELECT count(*) FROM pg_constraint
         WHERE conname IN ('uq_employees_uuid', 'uq_employees_uuid_org', 'chk_employees_not_own_manager_uuid',
                           'fk_employees_manager_uuid_same_org', 'fk_call_recordings_employee_uuid_same_org')) <> 5 THEN
        RAISE EXCEPTION '015 FAILED: a new constraint is missing';
    END IF;
    IF (SELECT count(*) FROM pg_attribute
         WHERE NOT attisdropped AND atttypid = 'uuid'::regtype
           AND ((attrelid = 'public.employees'::regclass AND attname IN ('employee_uuid', 'manager_employee_uuid'))
             OR (attrelid = 'public.call_recordings'::regclass AND attname = 'employee_uuid'))) <> 3 THEN
        RAISE EXCEPTION '015 FAILED: the new columns are not of type uuid';
    END IF;
END
$final$;
