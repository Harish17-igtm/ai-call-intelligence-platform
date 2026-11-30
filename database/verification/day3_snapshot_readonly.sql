-- =============================================================================
-- day3_snapshot_readonly.sql  -  READ-ONLY snapshot for the Day 3 recording upload verification
--                                (SCRATCH database ai_call_m1_scratch only)
--
-- Run as m1s_app (the application login), from the project root, before and after each approved
-- Day 3 database step (gates G2, G3, G4):
--   psql -X -v ON_ERROR_STOP=1 -P pager=off -h localhost -p 5432 -U m1s_app -d ai_call_m1_scratch -f database/verification/day3_snapshot_readonly.sql
--
-- Everything runs in a READ ONLY transaction that ends with ROLLBACK, so nothing can change.
-- RLS is never bypassed: the tenant setting is set (for this transaction only) to each known
-- organization in turn, and each section sees only that organization's rows.
--
-- Comparing outputs shows what changed:
--   - Y4 organizations: every count and "last change" time must stay identical.
--   - h2h001 (Rizz Tech): only D3V categories/products, D3V employees and their recordings.
--   - The COMPANY_ADMIN row of h2h001: same status and same last change time.
-- Prints counts, statuses, D3V test names and codes, file names, sizes and YES/NO checks only:
-- never a password, a password hash, a full storage key, the administrator's name or e-mail.
-- =============================================================================
\set ON_ERROR_STOP on

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $guard$
BEGIN
    IF pg_catalog.current_database() <> 'ai_call_m1_scratch'
       OR session_user::text <> 'm1s_app'
       OR (SELECT r.rolsuper OR r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname = session_user) THEN
        RAISE EXCEPTION 'DAY3 SNAPSHOT REFUSED: wrong database or login - nothing was read';
    END IF;
END
$guard$;

\echo '=== Day 3 read-only snapshot ==='
SELECT pg_catalog.current_database() AS database, session_user AS login,
       pg_catalog.to_char(pg_catalog.now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS taken_at_ist;

\echo ''
\echo '=== S1: counts per organization (each section runs under RLS for that organization only) ==='
\x on

SELECT pg_catalog.set_config('app.current_organization_id', 'h2h001', true) AS tenant \gset
SELECT :'tenant' AS organization,
    (SELECT count(*) FROM public.call_categories) AS categories,
    (SELECT count(*) FROM public.call_categories WHERE status = 'active') AS categories_active,
    (SELECT count(*) FROM public.product_services) AS products,
    (SELECT count(*) FROM public.product_services WHERE status = 'active') AS products_active,
    (SELECT count(*) FROM public.call_recordings) AS recordings,
    (SELECT count(*) FROM public.call_recordings WHERE upload_status = 'uploading') AS recordings_uploading,
    (SELECT count(*) FROM public.call_recordings WHERE upload_status = 'uploaded') AS recordings_uploaded,
    (SELECT count(*) FROM public.call_recordings WHERE upload_status = 'failed') AS recordings_failed,
    (SELECT max(updated_at) FROM public.call_recordings) AS recordings_last_change,
    (SELECT count(*) FROM public.departments) AS departments,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT max(updated_at) FROM public.users) AS users_last_change,
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT count(*) FROM public.employees WHERE employment_status = 'active') AS employees_active,
    (SELECT max(updated_at) FROM public.employees) AS employees_last_change;

SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_a', true) AS tenant \gset
SELECT :'tenant' AS organization,
    (SELECT count(*) FROM public.call_categories) AS categories,
    (SELECT count(*) FROM public.product_services) AS products,
    (SELECT count(*) FROM public.call_recordings) AS recordings,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT max(updated_at) FROM public.users) AS users_last_change,
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT max(updated_at) FROM public.employees) AS employees_last_change;

SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_b', true) AS tenant \gset
SELECT :'tenant' AS organization,
    (SELECT count(*) FROM public.call_categories) AS categories,
    (SELECT count(*) FROM public.product_services) AS products,
    (SELECT count(*) FROM public.call_recordings) AS recordings,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT max(updated_at) FROM public.users) AS users_last_change,
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT max(updated_at) FROM public.employees) AS employees_last_change;

SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_s', true) AS tenant \gset
SELECT :'tenant' AS organization,
    (SELECT count(*) FROM public.call_categories) AS categories,
    (SELECT count(*) FROM public.product_services) AS products,
    (SELECT count(*) FROM public.call_recordings) AS recordings,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT max(updated_at) FROM public.users) AS users_last_change,
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT max(updated_at) FROM public.employees) AS employees_last_change;

SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_i', true) AS tenant \gset
SELECT :'tenant' AS organization,
    (SELECT count(*) FROM public.call_categories) AS categories,
    (SELECT count(*) FROM public.product_services) AS products,
    (SELECT count(*) FROM public.call_recordings) AS recordings,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT max(updated_at) FROM public.users) AS users_last_change,
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT max(updated_at) FROM public.employees) AS employees_last_change;

\x off

\echo ''
\echo '=== S2: Rizz Tech (h2h001) details ==='
SELECT pg_catalog.set_config('app.current_organization_id', 'h2h001', true) AS tenant \gset

\echo '--- S2a: COMPANY_ADMIN account(s) - status and last change only (no name, no e-mail) ---'
SELECT u.user_id, r.role_code, u.status, u.updated_at AS last_change
FROM public.users u JOIN public.roles r ON r.role_id = u.role_id
WHERE r.role_code = 'COMPANY_ADMIN'
ORDER BY u.user_id;

\echo '--- S2b: D3V test categories and products/services ---'
SELECT 'call category' AS list, category_id AS id, category_name AS name, status
FROM public.call_categories WHERE category_name LIKE 'D3V %'
UNION ALL
SELECT 'product/service', product_service_id, product_service_name, status
FROM public.product_services WHERE product_service_name LIKE 'D3V %'
ORDER BY 1, 3;

\echo '--- S2c: D3V test employees (created by the Day 3 tests) ---'
SELECT e.employee_code, r.role_code, e.employment_status, u.status AS login_status
FROM public.employees e
JOIN public.users u ON u.user_id = e.user_id
JOIN public.roles r ON r.role_id = u.role_id
WHERE e.employee_code LIKE 'D3V-%'
ORDER BY e.employee_code;

\echo '--- S2d: recordings (newest first; storage key shown only as a YES/NO layout check) ---'
SELECT rec.recording_id,
       e.employee_code,
       rec.original_filename,
       rec.recording_date,
       c.category_name,
       p.product_service_name,
       rec.upload_status,
       rec.recording_status,
       rec.upload_failure_reason,
       rec.mime_type,
       rec.file_extension,
       rec.file_size_bytes,
       pg_catalog.left(rec.file_sha256, 12) AS sha256_start,
       rec.storage_provider,
       rec.storage_bucket,
       (rec.storage_key ~ '^tenants/h2h001/recordings/[0-9]{4}/[0-9]{2}/[0-9a-f-]{36}\.(mp3|wav|m4a|aac)$') AS key_layout_ok,
       rec.consent_version,
       (rec.consent_declared_at IS NOT NULL) AS consent_recorded,
       rec.uploaded_at
FROM public.call_recordings rec
JOIN public.employees e ON e.employee_id = rec.employee_id
JOIN public.call_categories c ON c.category_id = rec.category_id
JOIN public.product_services p ON p.product_service_id = rec.product_service_id
ORDER BY rec.recording_id DESC
LIMIT 30;

ROLLBACK;
\echo '=== DONE: read-only snapshot finished with ROLLBACK (nothing was changed) ==='
