-- =============================================================================
-- scenario_post_cutover_writes.sql  -  writes the NEW application makes after 017 (UUID ids). COMMITS its rows
-- so rollback_017.sql can prove that records created after the cutover keep their BIGINT relationships.
--
--   psql -X -v ON_ERROR_STOP=1 -v tag=P1 -h localhost -p 5432 -U m1s_migrator -d ai_call_uuid_migration_test \
--        -f database/uuid_migration/scenario_post_cutover_writes.sql
-- =============================================================================
\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\if :{?tag}
\else
\set tag P1
\endif

BEGIN;
SELECT set_config('uuid_migration.tag', :'tag', true) AS tag \gset
SELECT set_config('app.current_organization_id', 'uuidtest_org_a', true) AS ctx \gset

DO $guard$
BEGIN
    IF current_database() <> 'ai_call_uuid_migration_test' THEN RAISE EXCEPTION 'SCENARIO: BLOCKED - ai_call_uuid_migration_test only'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id' AND NOT attisdropped) THEN
        RAISE EXCEPTION 'SCENARIO: needs the state after 017';
    END IF;
END
$guard$;

-- P1 insert exactly as the new application does: no id, a UUID manager
INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, employment_status, manager_employee_id)
SELECT 'uuidtest_org_a', NULL, 'UT-A-' || :'tag' || '-1', 'UUID Test Post-cutover 1', 'active', m.employee_id
FROM public.employees m WHERE m.organization_id = 'uuidtest_org_a' AND m.employee_code = 'UT-A-002';
INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, employment_status)
VALUES ('uuidtest_org_a', NULL, 'UT-A-' || :'tag' || '-2', 'UUID Test Post-cutover 2', 'active');
DO $s$
DECLARE r record;
BEGIN
    SELECT e.employee_id, e.legacy_employee_id, e.legacy_manager_employee_id, m.legacy_employee_id AS expected_legacy_manager INTO r
      FROM public.employees e JOIN public.employees m ON m.employee_id = e.manager_employee_id
     WHERE e.employee_code = 'UT-A-' || current_setting('uuid_migration.tag') || '-1';
    IF r.employee_id IS NULL OR r.legacy_employee_id IS NULL THEN RAISE EXCEPTION 'FAIL P1: UUID or legacy id missing on a new employee'; END IF;
    IF r.legacy_manager_employee_id IS DISTINCT FROM r.expected_legacy_manager THEN RAISE EXCEPTION 'FAIL P1: legacy manager id was not derived from the UUID manager'; END IF;
    RAISE NOTICE 'PASS P1: new employee got a UUID, an identity legacy id and a derived legacy manager id';
END $s$;

-- P2 a recording with the UUID employee only
INSERT INTO public.call_recordings (organization_id, employee_id, uploaded_by_user_id, original_filename, recording_date, category_id, product_service_id,
    consent_declared_at, consent_version, storage_provider, storage_bucket, storage_key, mime_type, file_extension)
SELECT 'uuidtest_org_a', e.employee_id, u.user_id, 'postcutover-' || :'tag' || '-1.mp3', DATE '2026-03-05',
       (SELECT min(category_id) FROM public.call_categories), (SELECT min(product_service_id) FROM public.product_services),
       now(), 'v1', 'rustfs', 'uuid-test-bucket', 'uuidtest_org_a/postcutover/' || :'tag' || '/1.mp3', 'audio/mpeg', 'mp3'
FROM public.employees e, public.users u
WHERE e.employee_code = 'UT-A-' || :'tag' || '-1' AND u.email = 'uuid.employee.a3@example.test';
DO $s$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.call_recordings r JOIN public.employees e ON e.employee_id = r.employee_id
                    WHERE r.original_filename = 'postcutover-' || current_setting('uuid_migration.tag') || '-1.mp3' AND r.legacy_employee_id = e.legacy_employee_id) THEN
        RAISE EXCEPTION 'FAIL P2: recording legacy employee id was not derived';
    END IF;
    RAISE NOTICE 'PASS P2: new recording got a derived legacy employee id';
END $s$;

-- P3 change, clear and restore a manager with the UUID
UPDATE public.employees e SET manager_employee_id = m.employee_id FROM public.employees m
 WHERE e.employee_code = 'UT-A-' || :'tag' || '-2' AND m.employee_code = 'UT-A-003' AND m.organization_id = e.organization_id;
DO $s$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.employees e JOIN public.employees m ON m.employee_id = e.manager_employee_id
                    WHERE e.employee_code = 'UT-A-' || current_setting('uuid_migration.tag') || '-2' AND e.legacy_manager_employee_id = m.legacy_employee_id) THEN
        RAISE EXCEPTION 'FAIL P3: legacy manager id not synchronized on update';
    END IF;
    RAISE NOTICE 'PASS P3: manager update synchronized the legacy id';
END $s$;
UPDATE public.employees SET manager_employee_id = NULL WHERE employee_code = 'UT-A-' || :'tag' || '-2';
DO $s$
BEGIN
    IF EXISTS (SELECT 1 FROM public.employees WHERE employee_code = 'UT-A-' || current_setting('uuid_migration.tag') || '-2' AND legacy_manager_employee_id IS NOT NULL) THEN
        RAISE EXCEPTION 'FAIL P4: clearing the UUID manager left a legacy manager';
    END IF;
    RAISE NOTICE 'PASS P4: clearing the manager cleared the legacy id too';
END $s$;
UPDATE public.employees e SET manager_employee_id = m.employee_id FROM public.employees m
 WHERE e.employee_code = 'UT-A-' || :'tag' || '-2' AND m.employee_code = 'UT-A-004' AND m.organization_id = e.organization_id;

COMMIT;
\echo 'POST-CUTOVER WRITES: committed (2 employees, 1 recording added to organization uuidtest_org_a)'
