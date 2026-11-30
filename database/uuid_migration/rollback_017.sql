-- =============================================================================
-- rollback_017.sql  -  undo the CUTOVER (017) and return to the post-016 state (BIGINT identity + UUID next to it)
--
-- Use only while the legacy columns still exist (they are never dropped by 017). The application must be
-- stopped and the PREVIOUS (BIGINT) application version deployed afterwards.
-- NOTHING IS LOST: employees, manager links and recordings created after the cutover already carry a
-- derived legacy BIGINT (post-cutover triggers), so the BIGINT relationships are complete. The script
-- REFUSES to run if any legacy/UUID pair disagrees or is missing.
-- Result: employee_id / manager_employee_id / call_recordings.employee_id are BIGINT again (primary key,
-- foreign keys, indexes with their ORIGINAL names); employee_uuid / manager_employee_uuid exist with
-- their 015/016 names and the expand-phase sync triggers are back, so the old application works.
--
--   psql -X -v ON_ERROR_STOP=1 --single-transaction -v expected_database=<database> \
--        -h localhost -p 5432 -U <owner> -d <database> -f database/uuid_migration/rollback_017.sql
-- =============================================================================
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';
SELECT set_config('uuid_migration.expected_database', :'expected_database', true) AS expected_database;

ALTER TABLE public.employees       NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.call_recordings NO FORCE ROW LEVEL SECURITY;

SELECT set_config('uuid_migration.employees_before',  (SELECT count(*)::text FROM public.employees), true),
       set_config('uuid_migration.recordings_before', (SELECT count(*)::text FROM public.call_recordings), true),
       set_config('uuid_migration.managers_before',   (SELECT count(*)::text FROM public.employees WHERE manager_employee_id IS NOT NULL), true);

DO $guard$
BEGIN
    IF current_database() <> current_setting('uuid_migration.expected_database') THEN
        RAISE EXCEPTION 'ROLLBACK REFUSED: connected to %, expected %', current_database(), current_setting('uuid_migration.expected_database');
    END IF;
    IF NOT (pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.employees'::regclass), 'USAGE')
        AND pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.call_recordings'::regclass), 'USAGE')) THEN
        RAISE EXCEPTION 'ROLLBACK REFUSED: run as the owner of employees and call_recordings';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id' AND NOT attisdropped) THEN
        RAISE EXCEPTION 'ROLLBACK REFUSED: 017 is not applied (no legacy_employee_id) or the legacy columns were already removed';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class WHERE oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass) AND relforcerowsecurity) THEN
        RAISE EXCEPTION 'ROLLBACK REFUSED: row-level security still forced';
    END IF;
    -- every row must carry a consistent pair; otherwise the BIGINT relationships would be wrong or incomplete
    IF EXISTS (SELECT 1 FROM public.employees WHERE legacy_employee_id IS NULL)
       OR EXISTS (SELECT 1 FROM public.call_recordings WHERE legacy_employee_id IS NULL)
       OR EXISTS (SELECT 1 FROM public.employees e LEFT JOIN public.employees m ON m.employee_id = e.manager_employee_id AND m.organization_id = e.organization_id
                   WHERE (e.manager_employee_id IS NULL) <> (e.legacy_manager_employee_id IS NULL)
                      OR (e.manager_employee_id IS NOT NULL AND m.legacy_employee_id IS DISTINCT FROM e.legacy_manager_employee_id))
       OR EXISTS (SELECT 1 FROM public.call_recordings r LEFT JOIN public.employees e ON e.employee_id = r.employee_id AND e.organization_id = r.organization_id
                   WHERE e.legacy_employee_id IS DISTINCT FROM r.legacy_employee_id) THEN
        RAISE EXCEPTION 'ROLLBACK REFUSED: a legacy BIGINT id is missing or disagrees with its UUID; nothing was changed';
    END IF;
END
$guard$;

-- post-cutover synchronization out
DROP TRIGGER trg_employees_protect_uuid             ON public.employees;
DROP TRIGGER trg_employees_sync_manager_link        ON public.employees;
DROP TRIGGER trg_call_recordings_sync_employee_link ON public.call_recordings;
DROP FUNCTION public.employees_protect_uuid();
DROP FUNCTION public.employees_sync_manager_link();
DROP FUNCTION public.call_recordings_sync_employee_link();

-- column names back (UUID first, so the original names are free)
ALTER TABLE public.employees RENAME COLUMN employee_id                 TO employee_uuid;
ALTER TABLE public.employees RENAME COLUMN manager_employee_id         TO manager_employee_uuid;
ALTER TABLE public.employees RENAME COLUMN legacy_employee_id          TO employee_id;
ALTER TABLE public.employees RENAME COLUMN legacy_manager_employee_id  TO manager_employee_id;
ALTER TABLE public.call_recordings RENAME COLUMN employee_id           TO employee_uuid;
ALTER TABLE public.call_recordings RENAME COLUMN legacy_employee_id    TO employee_id;

-- UUID objects take their expand-phase names, then the BIGINT objects their original names
ALTER TABLE public.employees       RENAME CONSTRAINT uq_employees_id_org                  TO uq_employees_uuid_org;
ALTER TABLE public.employees       RENAME CONSTRAINT fk_employees_manager_same_org        TO fk_employees_manager_uuid_same_org;
ALTER TABLE public.employees       RENAME CONSTRAINT chk_employees_not_own_manager        TO chk_employees_not_own_manager_uuid;
ALTER TABLE public.call_recordings RENAME CONSTRAINT fk_call_recordings_employee_same_org TO fk_call_recordings_employee_uuid_same_org;
ALTER INDEX public.idx_employees_org_manager             RENAME TO idx_employees_org_manager_uuid;
ALTER INDEX public.idx_call_recordings_org_employee_date RENAME TO idx_call_recordings_org_employee_uuid_date;
ALTER TABLE public.employees       RENAME CONSTRAINT uq_employees_legacy_id_org                  TO uq_employees_id_org;
ALTER TABLE public.employees       RENAME CONSTRAINT fk_employees_legacy_manager_same_org        TO fk_employees_manager_same_org;
ALTER TABLE public.employees       RENAME CONSTRAINT chk_employees_not_own_legacy_manager        TO chk_employees_not_own_manager;
ALTER TABLE public.call_recordings RENAME CONSTRAINT fk_call_recordings_legacy_employee_same_org TO fk_call_recordings_employee_same_org;
ALTER INDEX public.idx_employees_org_legacy_manager             RENAME TO idx_employees_org_manager;
ALTER INDEX public.idx_call_recordings_org_legacy_employee_date RENAME TO idx_call_recordings_org_employee_date;

-- primary key back on the BIGINT identity; UUID stays unique and NOT NULL (as after 016)
ALTER TABLE public.employees DROP CONSTRAINT employees_pkey;
ALTER TABLE public.employees DROP CONSTRAINT uq_employees_legacy_employee_id;
ALTER TABLE public.employees ADD CONSTRAINT employees_pkey PRIMARY KEY (employee_id);
ALTER TABLE public.employees ALTER COLUMN employee_uuid SET NOT NULL;
ALTER TABLE public.employees ADD CONSTRAINT uq_employees_uuid UNIQUE (employee_uuid);

\ir sync_pre_cutover.sql

DO $proof$
DECLARE
    v record; v_n bigint; v_problems text[] := ARRAY[]::text[];
BEGIN
    IF (SELECT count(*) FROM pg_attribute WHERE NOT attisdropped AND
          ((attrelid = 'public.employees'::regclass AND ((attname = 'employee_id' AND atttypid = 'bigint'::regtype AND attnotnull AND attidentity = 'a')
                                                      OR (attname = 'manager_employee_id' AND atttypid = 'bigint'::regtype)
                                                      OR (attname = 'employee_uuid' AND atttypid = 'uuid'::regtype AND attnotnull)
                                                      OR (attname = 'manager_employee_uuid' AND atttypid = 'uuid'::regtype)))
        OR (attrelid = 'public.call_recordings'::regclass AND ((attname = 'employee_id' AND atttypid = 'bigint'::regtype AND attnotnull)
                                                            OR (attname = 'employee_uuid' AND atttypid = 'uuid'::regtype AND attnotnull))))) <> 6 THEN
        v_problems := v_problems || 'column types or NOT NULL are not as after 016';
    END IF;
    FOR v IN SELECT * FROM (VALUES
        ('employees_pkey', 'p', ARRAY['employee_id'], NULL, NULL::text[]),
        ('uq_employees_id_org', 'u', ARRAY['employee_id', 'organization_id'], NULL, NULL),
        ('uq_employees_uuid', 'u', ARRAY['employee_uuid'], NULL, NULL),
        ('uq_employees_uuid_org', 'u', ARRAY['employee_uuid', 'organization_id'], NULL, NULL),
        ('fk_employees_manager_same_org', 'f', ARRAY['manager_employee_id', 'organization_id'], 'employees', ARRAY['employee_id', 'organization_id']),
        ('fk_employees_manager_uuid_same_org', 'f', ARRAY['manager_employee_uuid', 'organization_id'], 'employees', ARRAY['employee_uuid', 'organization_id']),
        ('fk_call_recordings_employee_same_org', 'f', ARRAY['employee_id', 'organization_id'], 'employees', ARRAY['employee_id', 'organization_id']),
        ('fk_call_recordings_employee_uuid_same_org', 'f', ARRAY['employee_uuid', 'organization_id'], 'employees', ARRAY['employee_uuid', 'organization_id'])
      ) AS t(name, kind, cols, refrel, refcols)
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint c
             WHERE c.conname = v.name AND c.contype::text = v.kind AND c.convalidated AND NOT c.condeferrable
               AND (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) = v.cols
               AND (v.kind <> 'f' OR ((SELECT relname::text FROM pg_class WHERE oid = c.confrelid) = v.refrel
                    AND (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                           JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) = v.refcols
                    AND c.confdeltype = 'r' AND c.confupdtype = 'a'))) THEN
            v_problems := v_problems || format('constraint %s is not as expected', v.name);
        END IF;
    END LOOP;
    FOR v IN SELECT * FROM (VALUES
        ('employees count changed', $q$SELECT abs(count(*) - current_setting('uuid_migration.employees_before')::bigint) FROM public.employees$q$),
        ('recordings count changed', $q$SELECT abs(count(*) - current_setting('uuid_migration.recordings_before')::bigint) FROM public.call_recordings$q$),
        ('manager link count changed', $q$SELECT abs(count(*) - current_setting('uuid_migration.managers_before')::bigint) FROM public.employees WHERE manager_employee_id IS NOT NULL$q$),
        ('manager pair mismatch', $q$SELECT count(*) FROM public.employees e LEFT JOIN public.employees m ON m.employee_id = e.manager_employee_id AND m.organization_id = e.organization_id WHERE (e.manager_employee_id IS NULL) <> (e.manager_employee_uuid IS NULL) OR (e.manager_employee_id IS NOT NULL AND m.employee_uuid IS DISTINCT FROM e.manager_employee_uuid)$q$),
        ('recording pair mismatch', $q$SELECT count(*) FROM public.call_recordings r LEFT JOIN public.employees e ON e.employee_id = r.employee_id AND e.organization_id = r.organization_id WHERE e.employee_uuid IS DISTINCT FROM r.employee_uuid$q$)
      ) AS t(label, query)
    LOOP
        EXECUTE v.query INTO v_n;
        RAISE NOTICE 'rollback proof [%]: %', v.label, v_n;
        IF v_n <> 0 THEN v_problems := v_problems || format('%s (%s)', v.label, v_n); END IF;
    END LOOP;
    IF pg_get_serial_sequence('public.employees', 'employee_id') IS DISTINCT FROM 'public.employees_employee_id_seq' THEN
        v_problems := v_problems || 'identity sequence is not on employee_id';
    END IF;
    IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'
          AND tgname IN ('trg_employees_set_updated_at', 'trg_call_recordings_set_updated_at', 'trg_employees_protect_uuid',
                         'trg_employees_sync_manager_link', 'trg_call_recordings_sync_employee_link')) <> 5 THEN
        v_problems := v_problems || 'trigger set is not the expected five';
    END IF;
    IF cardinality(v_problems) > 0 THEN
        RAISE EXCEPTION 'ROLLBACK PROOF FAILED - nothing was changed: %', array_to_string(v_problems, '; ');
    END IF;
END
$proof$;

ALTER TABLE public.employees       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.call_recordings FORCE ROW LEVEL SECURITY;
DO $rls$
BEGIN
    IF (SELECT count(*) FROM pg_class WHERE oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)
          AND relrowsecurity AND relforcerowsecurity) <> 2 THEN
        RAISE EXCEPTION 'ROLLBACK FAILED: row-level security is not enabled and forced';
    END IF;
END
$rls$;
