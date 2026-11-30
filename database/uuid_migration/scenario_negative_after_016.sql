-- =============================================================================
-- scenario_negative_after_016.sql  -  writes that MUST be refused in the state after 016 (before 017).
-- Always ROLLED BACK. Every case prints PASS (refused with the expected SQLSTATE) or the script aborts.
--   psql -X -v ON_ERROR_STOP=1 -h localhost -p 5432 -U m1s_migrator -d ai_call_uuid_migration_test \
--        -f database/uuid_migration/scenario_negative_after_016.sql
-- =============================================================================
\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
BEGIN;
SELECT set_config('app.current_organization_id', 'uuidtest_org_b', true) AS ctx \gset
SELECT employee_uuid::text AS b_uuid, employee_id::text AS b_id FROM public.employees WHERE employee_code = 'UT-B-001' \gset
SELECT set_config('app.current_organization_id', 'uuidtest_org_a', true) AS ctx \gset
SELECT employee_uuid::text AS a3_uuid, employee_id::text AS a3_id FROM public.employees WHERE employee_code = 'UT-A-003' \gset
SELECT employee_uuid::text AS a4_uuid, employee_id::text AS a4_id FROM public.employees WHERE employee_code = 'UT-A-004' \gset
SELECT employee_uuid::text AS a2_uuid FROM public.employees WHERE employee_code = 'UT-A-002' \gset

DO $guard$
BEGIN
    IF current_database() <> 'ai_call_uuid_migration_test' THEN RAISE EXCEPTION 'NEGATIVE: BLOCKED - ai_call_uuid_migration_test only'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'employee_uuid' AND attnotnull AND NOT attisdropped)
       OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id' AND NOT attisdropped) THEN
        RAISE EXCEPTION 'NEGATIVE: needs the state after 016, before 017';
    END IF;
END
$guard$;

CREATE FUNCTION pg_temp.expect_error(p_label text, p_sql text, p_sqlstate text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_failed boolean := true; v_state text; v_msg text;
BEGIN
    BEGIN
        EXECUTE p_sql;
        v_failed := false;
    EXCEPTION WHEN OTHERS THEN
        v_state := SQLSTATE; v_msg := SQLERRM;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'FAIL [%]: the statement was ACCEPTED but must be refused (%)', p_label, p_sqlstate; END IF;
    IF v_state <> p_sqlstate THEN RAISE EXCEPTION 'FAIL [%]: refused with % (%), expected %', p_label, v_state, v_msg, p_sqlstate; END IF;
    RAISE NOTICE 'PASS [%]: refused with % - %', p_label, v_state, v_msg;
END $f$;

CREATE FUNCTION pg_temp.recording_sql(p_cols text, p_vals text) RETURNS text LANGUAGE sql AS $f$
    SELECT format($q$INSERT INTO public.call_recordings (organization_id, %s, uploaded_by_user_id, original_filename, recording_date, category_id, product_service_id,
        consent_declared_at, consent_version, storage_provider, storage_bucket, storage_key, mime_type, file_extension)
        SELECT 'uuidtest_org_a', %s, (SELECT min(user_id) FROM public.users), 'neg.mp3', DATE '2026-03-01',
        (SELECT min(category_id) FROM public.call_categories), (SELECT min(product_service_id) FROM public.product_services),
        now(), 'v1', 'rustfs', 'uuid-test-bucket', 'neg/' || gen_random_uuid()::text, 'audio/mpeg', 'mp3'$q$, p_cols, p_vals)
$f$;

SELECT pg_temp.expect_error('recording for another organization''s employee (UUID)', pg_temp.recording_sql('employee_uuid', format('%L::uuid', :'b_uuid')), '23503');
SELECT pg_temp.expect_error('recording for another organization''s employee (BIGINT)', pg_temp.recording_sql('employee_id', format('%L::bigint', :'b_id')), '23503');
SELECT pg_temp.expect_error('recording with no employee at all', pg_temp.recording_sql('employee_id', 'NULL::bigint'), '23502');
SELECT pg_temp.expect_error('recording with an id and a UUID of different employees', pg_temp.recording_sql('employee_id, employee_uuid', format('%L::bigint, %L::uuid', :'a3_id', :'a4_uuid')), '23514');
SELECT pg_temp.expect_error('manager from another organization (UUID)',
    format($q$UPDATE public.employees SET manager_employee_uuid = %L::uuid WHERE employee_code = 'UT-A-004'$q$, :'b_uuid'), '23503');
SELECT pg_temp.expect_error('manager from another organization (BIGINT)',
    format($q$UPDATE public.employees SET manager_employee_id = %L::bigint WHERE employee_code = 'UT-A-004'$q$, :'b_id'), '23503');
SELECT pg_temp.expect_error('employee as their own manager (UUID)',
    $q$UPDATE public.employees SET manager_employee_uuid = employee_uuid WHERE employee_code = 'UT-A-004'$q$, '23514');
SELECT pg_temp.expect_error('employee as their own manager (BIGINT)',
    $q$UPDATE public.employees SET manager_employee_id = employee_id WHERE employee_code = 'UT-A-004'$q$, '23514');
SELECT pg_temp.expect_error('manager id and UUID of different employees',
    format($q$UPDATE public.employees SET manager_employee_id = %L::bigint, manager_employee_uuid = %L::uuid WHERE employee_code = 'UT-A-007'$q$, :'a3_id', :'a2_uuid'), '23514');
SELECT pg_temp.expect_error('changing an employee UUID',
    $q$UPDATE public.employees SET employee_uuid = gen_random_uuid() WHERE employee_code = 'UT-A-004'$q$, '23001');
SELECT pg_temp.expect_error('clearing an employee UUID', $q$UPDATE public.employees SET employee_uuid = NULL WHERE employee_code = 'UT-A-004'$q$, '23001');
SELECT pg_temp.expect_error('duplicate employee UUID',
    format($q$INSERT INTO public.employees (organization_id, employee_code, full_name, employee_uuid) VALUES ('uuidtest_org_a', 'UT-A-DUP', 'Dup', %L::uuid)$q$, :'a3_uuid'), '23505');
SELECT pg_temp.expect_error('deleting an employee that has recordings (RESTRICT)',
    $q$DELETE FROM public.employees WHERE employee_code = 'UT-A-003'$q$, '23001');
SELECT pg_temp.expect_error('deleting a manager that has reports (RESTRICT)',
    $q$DELETE FROM public.employees WHERE employee_code = 'UT-A-001'$q$, '23001');

ROLLBACK;
\echo 'NEGATIVE CASES AFTER 016: every case refused as expected; nothing kept'
