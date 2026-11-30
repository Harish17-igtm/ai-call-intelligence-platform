-- =============================================================================
-- rollback_015_016.sql  -  remove everything 015 and 016 added (valid ONLY before 017)
--
-- The BIGINT schema was never changed by 015/016, so this simply drops the UUID columns, their keys,
-- indexes, triggers and functions. No BIGINT data is touched. Refuses to run after 017.
--
--   psql -X -v ON_ERROR_STOP=1 --single-transaction -v expected_database=<database> \
--        -h localhost -p 5432 -U <owner> -d <database> -f database/uuid_migration/rollback_015_016.sql
-- =============================================================================
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SELECT set_config('uuid_migration.expected_database', :'expected_database', true) AS expected_database;

DO $guard$
BEGIN
    IF current_database() <> current_setting('uuid_migration.expected_database') THEN
        RAISE EXCEPTION 'ROLLBACK REFUSED: connected to %, expected %', current_database(), current_setting('uuid_migration.expected_database');
    END IF;
    IF NOT (pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.employees'::regclass), 'USAGE')
        AND pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.call_recordings'::regclass), 'USAGE')) THEN
        RAISE EXCEPTION 'ROLLBACK REFUSED: run as the owner of employees and call_recordings';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id' AND NOT attisdropped) THEN
        RAISE EXCEPTION 'ROLLBACK REFUSED: 017 is applied; use rollback_017.sql first';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'employee_uuid' AND NOT attisdropped) THEN
        RAISE EXCEPTION 'ROLLBACK REFUSED: 015 is not applied';
    END IF;
END
$guard$;

DROP TRIGGER trg_employees_protect_uuid             ON public.employees;
DROP TRIGGER trg_employees_sync_manager_link        ON public.employees;
DROP TRIGGER trg_call_recordings_sync_employee_link ON public.call_recordings;
DROP FUNCTION public.employees_protect_uuid();
DROP FUNCTION public.employees_sync_manager_link();
DROP FUNCTION public.call_recordings_sync_employee_link();

ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_employee_uuid_same_org;
ALTER TABLE public.employees       DROP CONSTRAINT fk_employees_manager_uuid_same_org;
DROP INDEX public.idx_call_recordings_org_employee_uuid_date;
DROP INDEX public.idx_employees_org_manager_uuid;
ALTER TABLE public.employees DROP CONSTRAINT chk_employees_not_own_manager_uuid;
ALTER TABLE public.employees DROP CONSTRAINT uq_employees_uuid_org;
ALTER TABLE public.employees DROP CONSTRAINT uq_employees_uuid;
ALTER TABLE public.call_recordings DROP COLUMN employee_uuid;
ALTER TABLE public.employees DROP COLUMN manager_employee_uuid, DROP COLUMN employee_uuid;

DO $proof$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)
                  AND NOT attisdropped AND attname ~ 'uuid')
       OR (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)) <> 2
       OR (SELECT count(*) FROM pg_attribute WHERE NOT attisdropped AND atttypid = 'bigint'::regtype
             AND ((attrelid = 'public.employees'::regclass AND attname IN ('employee_id', 'manager_employee_id'))
               OR (attrelid = 'public.call_recordings'::regclass AND attname = 'employee_id'))) <> 3
       OR (SELECT count(*) FROM pg_class WHERE oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)
             AND relrowsecurity AND relforcerowsecurity) <> 2 THEN
        RAISE EXCEPTION 'ROLLBACK 015/016 FAILED: schema is not back to the original';
    END IF;
END
$proof$;
