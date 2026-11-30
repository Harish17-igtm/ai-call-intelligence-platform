-- =============================================================================
-- 016_employee_uuid_backfill_validate.sql  -  BACKFILL and VALIDATE phase of the employee UUID migration
--
-- Requires 015. Gives every existing employee a UUID, resolves every manager link and every
-- recording owner to the matching UUID THROUGH the original BIGINT id AND the organization, proves
-- the result with exact queries, validates the UUID foreign keys and makes the UUID columns
-- NOT NULL. The old application keeps working throughout (triggers from 015).
--
-- Row-Level Security: both tables have FORCE ROW LEVEL SECURITY, which binds even the table owner;
-- without a tenant setting an owner sees ZERO rows, so a backfill would silently change nothing and
-- every count below would "pass" on an empty view. This file therefore switches FORCE off for this
-- transaction only (the policies stay, every other role is still filtered), asserts that the
-- migration role really bypasses RLS before counting anything, and switches FORCE back on, checked
-- at the end. If anything fails the whole transaction (including the RLS change) is rolled back.
-- updated_at is NOT changed by the backfill (the two updated_at triggers are disabled and
-- re-enabled inside the transaction).
--
-- Every check is an exact count of real rows (no statistics). Any non-zero violation count raises an
-- exception, which aborts the transaction: the migration cannot succeed with bad data.
--
-- Run ONCE, as the OWNER of both tables, with the database name you expect:
--   psql -X -v ON_ERROR_STOP=1 --single-transaction -v expected_database=<database> \
--        -h localhost -p 5432 -U <owner> -d <database> -f database/migrations/016_employee_uuid_backfill_validate.sql
-- A missing -v expected_database is a psql syntax error, which aborts too.
-- Roll back later with database/uuid_migration/rollback_015_016.sql (before 017 only).
-- =============================================================================

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';
SELECT set_config('uuid_migration.expected_database', :'expected_database', true) AS expected_database;

DO $guard$
BEGIN
    IF current_database() <> current_setting('uuid_migration.expected_database') THEN
        RAISE EXCEPTION '016 REFUSED: connected to %, expected %', current_database(),
                        current_setting('uuid_migration.expected_database');
    END IF;
    IF NOT (pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.employees'::regclass), 'USAGE')
        AND pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.call_recordings'::regclass), 'USAGE')) THEN
        RAISE EXCEPTION '016 REFUSED: run as the owner of employees and call_recordings';
    END IF;
    IF (SELECT count(*) FROM pg_attribute WHERE NOT attisdropped AND atttypid = 'uuid'::regtype
          AND ((attrelid = 'public.employees'::regclass AND attname IN ('employee_uuid', 'manager_employee_uuid'))
            OR (attrelid = 'public.call_recordings'::regclass AND attname = 'employee_uuid'))) <> 3 THEN
        RAISE EXCEPTION '016 REFUSED: 015 has not been applied';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id' AND NOT attisdropped) THEN
        RAISE EXCEPTION '016 REFUSED: 017 has already been applied';
    END IF;
    IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'
          AND tgname IN ('trg_employees_set_updated_at', 'trg_call_recordings_set_updated_at', 'trg_employees_protect_uuid',
                         'trg_employees_sync_manager_link', 'trg_call_recordings_sync_employee_link')) <> 5 THEN
        RAISE EXCEPTION '016 REFUSED: an expected trigger is missing or disabled';
    END IF;
END
$guard$;

ALTER TABLE public.employees       NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.call_recordings NO FORCE ROW LEVEL SECURITY;

DO $bypass$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_class WHERE oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass) AND relforcerowsecurity) THEN
        RAISE EXCEPTION '016 REFUSED: row-level security is still forced; the migration role would see no rows';
    END IF;
    RAISE NOTICE 'before: employees=%, with manager=%, recordings=%',
        (SELECT count(*) FROM public.employees),
        (SELECT count(*) FROM public.employees WHERE manager_employee_id IS NOT NULL),
        (SELECT count(*) FROM public.call_recordings);
END
$bypass$;

-- -----------------------------------------------------------------------------
-- Backfill (updated_at triggers off so the timestamps are preserved)
-- -----------------------------------------------------------------------------
ALTER TABLE public.employees DISABLE TRIGGER trg_employees_set_updated_at;

UPDATE public.employees SET employee_uuid = gen_random_uuid() WHERE employee_uuid IS NULL;

UPDATE public.employees e
   SET manager_employee_uuid = m.employee_uuid
  FROM public.employees m
 WHERE e.manager_employee_id = m.employee_id
   AND e.organization_id = m.organization_id
   AND e.manager_employee_uuid IS DISTINCT FROM m.employee_uuid;

ALTER TABLE public.employees ENABLE TRIGGER trg_employees_set_updated_at;

ALTER TABLE public.call_recordings DISABLE TRIGGER trg_call_recordings_set_updated_at;

UPDATE public.call_recordings r
   SET employee_uuid = e.employee_uuid
  FROM public.employees e
 WHERE e.employee_id = r.employee_id
   AND e.organization_id = r.organization_id
   AND r.employee_uuid IS DISTINCT FROM e.employee_uuid;

ALTER TABLE public.call_recordings ENABLE TRIGGER trg_call_recordings_set_updated_at;

-- -----------------------------------------------------------------------------
-- Validation: every check must count exactly zero violations
-- -----------------------------------------------------------------------------
DO $assert$
DECLARE
    v_check record;
    v_n bigint;
    v_failures text[] := ARRAY[]::text[];
BEGIN
    FOR v_check IN SELECT t.label, t.query FROM (VALUES
      ('employees without employee_uuid',
        $q$SELECT count(*) FROM public.employees WHERE employee_uuid IS NULL$q$),
      ('duplicate employee_uuid',
        $q$SELECT count(*) FROM (SELECT employee_uuid FROM public.employees GROUP BY employee_uuid HAVING count(*) > 1) d$q$),
      ('manager id and manager UUID not both set or both empty',
        $q$SELECT count(*) FROM public.employees WHERE (manager_employee_id IS NULL) <> (manager_employee_uuid IS NULL)$q$),
      ('manager UUID differs from the UUID of the manager chosen by id (same organization)',
        $q$SELECT count(*) FROM public.employees e JOIN public.employees m ON m.employee_id = e.manager_employee_id AND m.organization_id = e.organization_id WHERE e.manager_employee_uuid IS DISTINCT FROM m.employee_uuid$q$),
      ('manager id with no employee of the same organization',
        $q$SELECT count(*) FROM public.employees e WHERE e.manager_employee_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.employee_id = e.manager_employee_id AND m.organization_id = e.organization_id)$q$),
      ('manager UUID with no employee of the same organization',
        $q$SELECT count(*) FROM public.employees e WHERE e.manager_employee_uuid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.employee_uuid = e.manager_employee_uuid AND m.organization_id = e.organization_id)$q$),
      ('manager in another organization (by id or by UUID)',
        $q$SELECT (SELECT count(*) FROM public.employees e JOIN public.employees m ON m.employee_id = e.manager_employee_id WHERE m.organization_id <> e.organization_id) + (SELECT count(*) FROM public.employees e JOIN public.employees m ON m.employee_uuid = e.manager_employee_uuid WHERE m.organization_id <> e.organization_id)$q$),
      ('employee managing themselves (by id or by UUID)',
        $q$SELECT count(*) FROM public.employees WHERE manager_employee_id = employee_id OR manager_employee_uuid = employee_uuid$q$),
      ('recordings without employee_uuid',
        $q$SELECT count(*) FROM public.call_recordings WHERE employee_uuid IS NULL$q$),
      ('recording UUID differs from the UUID of the employee chosen by id (same organization)',
        $q$SELECT count(*) FROM public.call_recordings r JOIN public.employees e ON e.employee_id = r.employee_id AND e.organization_id = r.organization_id WHERE r.employee_uuid IS DISTINCT FROM e.employee_uuid$q$),
      ('recording with no employee of the same organization (by id)',
        $q$SELECT count(*) FROM public.call_recordings r WHERE NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.employee_id = r.employee_id AND e.organization_id = r.organization_id)$q$),
      ('recording with no employee of the same organization (by UUID)',
        $q$SELECT count(*) FROM public.call_recordings r WHERE NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.employee_uuid = r.employee_uuid AND e.organization_id = r.organization_id)$q$),
      ('recording owned by an employee of another organization',
        $q$SELECT count(*) FROM public.call_recordings r JOIN public.employees e ON e.employee_uuid = r.employee_uuid WHERE e.organization_id <> r.organization_id$q$),
      ('employee login (user_id) missing or in another organization',
        $q$SELECT count(*) FROM public.employees e WHERE e.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.user_id = e.user_id AND u.organization_id = e.organization_id)$q$),
      ('employee department missing or in another organization',
        $q$SELECT count(*) FROM public.employees e WHERE e.department_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.department_id = e.department_id AND d.organization_id = e.organization_id)$q$),
      ('enabled triggers missing (expected 5)',
        $q$SELECT 5 - count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN ('trg_employees_set_updated_at','trg_call_recordings_set_updated_at','trg_employees_protect_uuid','trg_employees_sync_manager_link','trg_call_recordings_sync_employee_link')$q$)
    ) AS t(label, query)
    LOOP
        EXECUTE v_check.query INTO v_n;
        RAISE NOTICE 'check [%]: % violation(s)', v_check.label, v_n;
        IF v_n IS DISTINCT FROM 0 THEN
            v_failures := v_failures || format('%s (%s)', v_check.label, v_n);
        END IF;
    END LOOP;
    IF cardinality(v_failures) > 0 THEN
        RAISE EXCEPTION '016 VALIDATION FAILED - nothing was changed: %', array_to_string(v_failures, '; ');
    END IF;
    RAISE NOTICE 'after: employees=%, with manager=%, recordings=%, employee UUIDs=%',
        (SELECT count(*) FROM public.employees),
        (SELECT count(*) FROM public.employees WHERE manager_employee_uuid IS NOT NULL),
        (SELECT count(*) FROM public.call_recordings),
        (SELECT count(DISTINCT employee_uuid) FROM public.employees);
END
$assert$;

-- -----------------------------------------------------------------------------
-- Validate the UUID foreign keys (the RI check reads every row; RLS does not apply to it) and make
-- the UUID columns required. The triggers guarantee old-application writes still satisfy NOT NULL.
-- -----------------------------------------------------------------------------
ALTER TABLE public.employees       VALIDATE CONSTRAINT fk_employees_manager_uuid_same_org;
ALTER TABLE public.call_recordings VALIDATE CONSTRAINT fk_call_recordings_employee_uuid_same_org;
ALTER TABLE public.employees       ALTER COLUMN employee_uuid SET NOT NULL;
ALTER TABLE public.call_recordings ALTER COLUMN employee_uuid SET NOT NULL;

ALTER TABLE public.employees       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.call_recordings FORCE ROW LEVEL SECURITY;

DO $final$
BEGIN
    IF (SELECT count(*) FROM pg_constraint WHERE convalidated
          AND conname IN ('fk_employees_manager_uuid_same_org', 'fk_call_recordings_employee_uuid_same_org')) <> 2 THEN
        RAISE EXCEPTION '016 FAILED: a UUID foreign key is not validated';
    END IF;
    IF (SELECT count(*) FROM pg_attribute WHERE attnotnull AND NOT attisdropped
          AND ((attrelid = 'public.employees'::regclass AND attname = 'employee_uuid')
            OR (attrelid = 'public.call_recordings'::regclass AND attname = 'employee_uuid'))) <> 2 THEN
        RAISE EXCEPTION '016 FAILED: a UUID column is not NOT NULL';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)
          AND relrowsecurity AND relforcerowsecurity) <> 2 THEN
        RAISE EXCEPTION '016 FAILED: row-level security is not forced on both tables again';
    END IF;
END
$final$;
