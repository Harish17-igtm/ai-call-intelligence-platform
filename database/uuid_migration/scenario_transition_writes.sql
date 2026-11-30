-- =============================================================================
-- scenario_transition_writes.sql  -  writes the OLD application (BIGINT only) and a NEW one (UUID only)
-- would make while 015/016 are applied and 017 is not. COMMITS its rows on purpose: they must survive the
-- cutover (017) and the rollbacks, which is how "no record created during the transition is lost" is shown.
--
-- Run on ai_call_uuid_migration_test after 016 and before 017 (UUIDs backfilled). To run it twice use a different
-- -v tag=<text> (it would otherwise create the same employee codes again); default T1.
--   psql -X -v ON_ERROR_STOP=1 -v tag=T1 -h localhost -p 5432 -U m1s_migrator -d ai_call_uuid_migration_test \
--        -f database/uuid_migration/scenario_transition_writes.sql
-- Every step prints PASS or aborts the whole script (nothing is kept on failure).
-- =============================================================================
\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\if :{?tag}
\else
\set tag T1
\endif

BEGIN;
SELECT set_config('uuid_migration.tag', :'tag', true) AS tag \gset
SELECT set_config('app.current_organization_id', 'uuidtest_org_a', true) AS ctx \gset

DO $guard$
BEGIN
    IF current_database() <> 'ai_call_uuid_migration_test' THEN RAISE EXCEPTION 'SCENARIO: BLOCKED - ai_call_uuid_migration_test only'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'employee_uuid' AND attnotnull AND NOT attisdropped)
       OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id' AND NOT attisdropped) THEN
        RAISE EXCEPTION 'SCENARIO: needs the state after 016 (UUIDs backfilled), before 017; for the state after 015 only use scenario_smoke_after_015.sql';
    END IF;
END
$guard$;

-- S1 old application: insert an employee with a BIGINT manager only
INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, employment_status, manager_employee_id)
SELECT 'uuidtest_org_a', NULL, 'UT-A-' || :'tag' || '-1', 'UUID Test Transition 1', 'active', m.employee_id
FROM public.employees m WHERE m.organization_id = 'uuidtest_org_a' AND m.employee_code = 'UT-A-002';
DO $s$
DECLARE r record;
BEGIN
    SELECT e.employee_uuid, e.manager_employee_uuid, m.employee_uuid AS expected_manager_uuid INTO r
      FROM public.employees e JOIN public.employees m ON m.employee_id = e.manager_employee_id
     WHERE e.employee_code = 'UT-A-' || current_setting('uuid_migration.tag') || '-1';
    IF r.employee_uuid IS NULL THEN RAISE EXCEPTION 'FAIL S1: the new employee has no UUID (default not applied)'; END IF;
    IF r.manager_employee_uuid IS DISTINCT FROM r.expected_manager_uuid THEN RAISE EXCEPTION 'FAIL S1: manager UUID was not derived from the BIGINT manager'; END IF;
    RAISE NOTICE 'PASS S1: old-style employee insert got a UUID and a derived manager UUID';
END $s$;

-- S2 old application: employee without a manager
INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, employment_status)
VALUES ('uuidtest_org_a', NULL, 'UT-A-' || :'tag' || '-2', 'UUID Test Transition 2', 'active');

-- S3 old application: recording with the BIGINT employee id only
INSERT INTO public.call_recordings (organization_id, employee_id, uploaded_by_user_id, original_filename, recording_date, category_id, product_service_id,
    consent_declared_at, consent_version, storage_provider, storage_bucket, storage_key, mime_type, file_extension)
SELECT 'uuidtest_org_a', e.employee_id, u.user_id, 'transition-' || :'tag' || '-1.mp3', DATE '2026-03-01',
       (SELECT min(category_id) FROM public.call_categories), (SELECT min(product_service_id) FROM public.product_services),
       now(), 'v1', 'rustfs', 'uuid-test-bucket', 'uuidtest_org_a/transition/' || :'tag' || '/1.mp3', 'audio/mpeg', 'mp3'
FROM public.employees e, public.users u
WHERE e.employee_code = 'UT-A-' || :'tag' || '-1' AND u.email = 'uuid.employee.a3@example.test';
DO $s$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.call_recordings r JOIN public.employees e ON e.employee_id = r.employee_id
                    WHERE r.original_filename = 'transition-' || current_setting('uuid_migration.tag') || '-1.mp3' AND r.employee_uuid = e.employee_uuid) THEN
        RAISE EXCEPTION 'FAIL S3: recording UUID was not derived from the BIGINT employee id';
    END IF;
    RAISE NOTICE 'PASS S3: old-style recording insert got a derived employee UUID';
END $s$;

-- S4 old application: change the manager (BIGINT only), then clear it, then set it again
UPDATE public.employees e SET manager_employee_id = m.employee_id FROM public.employees m
 WHERE e.employee_code = 'UT-A-' || :'tag' || '-2' AND m.employee_code = 'UT-A-003' AND m.organization_id = e.organization_id;
DO $s$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.employees e JOIN public.employees m ON m.employee_id = e.manager_employee_id
                    WHERE e.employee_code = 'UT-A-' || current_setting('uuid_migration.tag') || '-2' AND e.manager_employee_uuid = m.employee_uuid) THEN
        RAISE EXCEPTION 'FAIL S4: manager UUID not synchronized on update';
    END IF;
    RAISE NOTICE 'PASS S4: old-style manager update synchronized the UUID';
END $s$;
UPDATE public.employees SET manager_employee_id = NULL WHERE employee_code = 'UT-A-' || :'tag' || '-2';
DO $s$
BEGIN
    IF EXISTS (SELECT 1 FROM public.employees WHERE employee_code = 'UT-A-' || current_setting('uuid_migration.tag') || '-2' AND manager_employee_uuid IS NOT NULL) THEN
        RAISE EXCEPTION 'FAIL S5: clearing the BIGINT manager left a UUID manager';
    END IF;
    RAISE NOTICE 'PASS S5: clearing the manager cleared both columns';
END $s$;
UPDATE public.employees e SET manager_employee_id = m.employee_id FROM public.employees m
 WHERE e.employee_code = 'UT-A-' || :'tag' || '-2' AND m.employee_code = 'UT-A-004' AND m.organization_id = e.organization_id;

-- S6 an unrelated update changes neither id
UPDATE public.employees SET designation = 'Transition Agent' WHERE employee_code = 'UT-A-' || :'tag' || '-1';

-- S7 NEW application style: UUID only (employee with a UUID manager; recording with a UUID employee)
INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, employment_status, manager_employee_uuid)
SELECT 'uuidtest_org_a', NULL, 'UT-A-' || :'tag' || '-3', 'UUID Test Transition 3', 'active', m.employee_uuid
FROM public.employees m WHERE m.organization_id = 'uuidtest_org_a' AND m.employee_code = 'UT-A-002';
INSERT INTO public.call_recordings (organization_id, employee_uuid, uploaded_by_user_id, original_filename, recording_date, category_id, product_service_id,
    consent_declared_at, consent_version, storage_provider, storage_bucket, storage_key, mime_type, file_extension)
SELECT 'uuidtest_org_a', e.employee_uuid, u.user_id, 'transition-' || :'tag' || '-2.mp3', DATE '2026-03-02',
       (SELECT min(category_id) FROM public.call_categories), (SELECT min(product_service_id) FROM public.product_services),
       now(), 'v1', 'rustfs', 'uuid-test-bucket', 'uuidtest_org_a/transition/' || :'tag' || '/2.mp3', 'audio/mpeg', 'mp3'
FROM public.employees e, public.users u
WHERE e.employee_code = 'UT-A-' || :'tag' || '-3' AND u.email = 'uuid.employee.a3@example.test';
DO $s$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.employees e JOIN public.employees m ON m.employee_uuid = e.manager_employee_uuid
                    WHERE e.employee_code = 'UT-A-' || current_setting('uuid_migration.tag') || '-3' AND e.manager_employee_id = m.employee_id)
       OR NOT EXISTS (SELECT 1 FROM public.call_recordings r JOIN public.employees e ON e.employee_uuid = r.employee_uuid
                       WHERE r.original_filename = 'transition-' || current_setting('uuid_migration.tag') || '-2.mp3' AND r.employee_id = e.employee_id) THEN
        RAISE EXCEPTION 'FAIL S7: UUID-only writes did not derive the BIGINT columns';
    END IF;
    RAISE NOTICE 'PASS S7: UUID-only employee and recording inserts derived the BIGINT ids';
END $s$;

COMMIT;
\echo 'TRANSITION WRITES: committed (3 employees, 2 recordings added to organization uuidtest_org_a)'
