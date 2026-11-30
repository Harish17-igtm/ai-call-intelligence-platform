-- =============================================================================
-- scenario_smoke_after_015.sql  -  the OLD application's basic writes still work right after 015 (before 016).
-- Everything is ROLLED BACK; no row is kept. (Existing employees still have NULL UUIDs in this window, so only
-- writes that do not depend on an existing employee's UUID are exercised here; the rest is in
-- scenario_transition_writes.sql after 016.)
--
--   psql -X -v ON_ERROR_STOP=1 -h localhost -p 5432 -U m1s_migrator -d ai_call_uuid_migration_test \
--        -f database/uuid_migration/scenario_smoke_after_015.sql
-- =============================================================================
\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
BEGIN;
SELECT set_config('app.current_organization_id', 'uuidtest_org_a', true) AS ctx \gset
DO $guard$
BEGIN
    IF current_database() <> 'ai_call_uuid_migration_test' THEN RAISE EXCEPTION 'SMOKE: BLOCKED - ai_call_uuid_migration_test only'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'employee_uuid' AND NOT attisdropped) THEN
        RAISE EXCEPTION 'SMOKE: 015 is not applied';
    END IF;
END
$guard$;

INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, employment_status)
VALUES ('uuidtest_org_a', NULL, 'UT-A-SMOKE-1', 'UUID Test Smoke 1', 'active');
INSERT INTO public.call_recordings (organization_id, employee_id, uploaded_by_user_id, original_filename, recording_date, category_id, product_service_id,
    consent_declared_at, consent_version, storage_provider, storage_bucket, storage_key, mime_type, file_extension)
SELECT 'uuidtest_org_a', e.employee_id, u.user_id, 'smoke-1.mp3', DATE '2026-03-01',
       (SELECT min(category_id) FROM public.call_categories), (SELECT min(product_service_id) FROM public.product_services),
       now(), 'v1', 'rustfs', 'uuid-test-bucket', 'uuidtest_org_a/smoke/1.mp3', 'audio/mpeg', 'mp3'
FROM public.employees e, public.users u WHERE e.employee_code = 'UT-A-SMOKE-1' AND u.email = 'uuid.employee.a3@example.test';
UPDATE public.employees SET designation = 'Smoke' WHERE employee_code = 'UT-A-001';
UPDATE public.employees SET manager_employee_id = NULL WHERE employee_code = 'UT-A-002';

DO $s$
BEGIN
    IF (SELECT employee_uuid FROM public.employees WHERE employee_code = 'UT-A-SMOKE-1') IS NULL THEN RAISE EXCEPTION 'FAIL: new employee has no UUID'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.call_recordings r JOIN public.employees e ON e.employee_id = r.employee_id
                    WHERE r.original_filename = 'smoke-1.mp3' AND r.employee_uuid = e.employee_uuid) THEN
        RAISE EXCEPTION 'FAIL: the BIGINT-only recording did not get its employee UUID';
    END IF;
    RAISE NOTICE 'PASS: old-style inserts and updates work after 015 (rolled back)';
END $s$;
ROLLBACK;
\echo 'SMOKE AFTER 015: done, nothing kept'
