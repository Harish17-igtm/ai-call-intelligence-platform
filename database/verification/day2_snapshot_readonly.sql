-- =============================================================================
-- day2_snapshot_readonly.sql  -  READ-ONLY snapshot for the Day 2 C6/C7 database verification
--                                (SCRATCH database ai_call_m1_scratch only)
--
-- Run as m1s_app (the application login), from the project root, BEFORE and AFTER the approved
-- run of backend/tests/integration/day2-departments-employees.integration.test.ts:
--   psql -X -v ON_ERROR_STOP=1 -P pager=off -h localhost -p 5432 -U m1s_app -d ai_call_m1_scratch -f database/verification/day2_snapshot_readonly.sql
--
-- Everything runs in a READ ONLY transaction that ends with ROLLBACK, so nothing can change.
-- RLS is never bypassed: the tenant setting is set (for this transaction only) to each known
-- organization in turn, and each section sees only that organization's rows.
--
-- Comparing the BEFORE and AFTER output proves which rows changed:
--   - Y4 organizations: every count and every "last change" time must be identical.
--   - h2h001 (Rizz Tech): +2 departments, +4 users, +4 employees, and only the D2V changes.
--   - The COMPANY_ADMIN row of h2h001: same status and same last change time.
-- Prints counts, statuses, D2V test names/codes/e-mails and YES/NO checks only: never a password,
-- a password hash, or the administrator's name or e-mail.
-- =============================================================================
\set ON_ERROR_STOP on

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $guard$
BEGIN
    IF pg_catalog.current_database() <> 'ai_call_m1_scratch'
       OR session_user::text <> 'm1s_app'
       OR (SELECT r.rolsuper OR r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname = session_user) THEN
        RAISE EXCEPTION 'DAY2 SNAPSHOT REFUSED: wrong database or login - nothing was read';
    END IF;
END
$guard$;

\echo '=== Day 2 read-only snapshot ==='
SELECT pg_catalog.current_database() AS database, session_user AS login,
       pg_catalog.to_char(pg_catalog.now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS taken_at_ist;

\echo ''
\echo '=== S1: counts per organization (each section runs under RLS for that organization only) ==='
\x on

SELECT pg_catalog.set_config('app.current_organization_id', 'h2h001', true) AS tenant \gset
SELECT :'tenant' AS organization,
    (SELECT count(*) FROM public.departments) AS departments,
    (SELECT count(*) FROM public.departments WHERE status = 'active') AS departments_active,
    (SELECT max(updated_at) FROM public.departments) AS departments_last_change,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT count(*) FROM public.users WHERE status = 'active') AS users_active,
    (SELECT count(*) FROM public.users u JOIN public.roles r ON r.role_id = u.role_id WHERE r.role_code = 'COMPANY_ADMIN') AS users_company_admin,
    (SELECT count(*) FROM public.users u JOIN public.roles r ON r.role_id = u.role_id WHERE r.role_code = 'MANAGER') AS users_manager,
    (SELECT count(*) FROM public.users u JOIN public.roles r ON r.role_id = u.role_id WHERE r.role_code = 'EMPLOYEE') AS users_employee,
    (SELECT max(updated_at) FROM public.users) AS users_last_change,
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT count(*) FROM public.employees WHERE employment_status = 'active') AS employees_active,
    (SELECT max(updated_at) FROM public.employees) AS employees_last_change;

SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_a', true) AS tenant \gset
SELECT :'tenant' AS organization,
    (SELECT count(*) FROM public.departments) AS departments,
    (SELECT max(updated_at) FROM public.departments) AS departments_last_change,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT count(*) FROM public.users WHERE status = 'active') AS users_active,
    (SELECT max(updated_at) FROM public.users) AS users_last_change,
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT count(*) FROM public.employees WHERE employment_status = 'active') AS employees_active,
    (SELECT max(updated_at) FROM public.employees) AS employees_last_change;

SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_b', true) AS tenant \gset
SELECT :'tenant' AS organization,
    (SELECT count(*) FROM public.departments) AS departments,
    (SELECT max(updated_at) FROM public.departments) AS departments_last_change,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT count(*) FROM public.users WHERE status = 'active') AS users_active,
    (SELECT max(updated_at) FROM public.users) AS users_last_change,
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT count(*) FROM public.employees WHERE employment_status = 'active') AS employees_active,
    (SELECT max(updated_at) FROM public.employees) AS employees_last_change;

SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_s', true) AS tenant \gset
SELECT :'tenant' AS organization,
    (SELECT count(*) FROM public.departments) AS departments,
    (SELECT max(updated_at) FROM public.departments) AS departments_last_change,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT count(*) FROM public.users WHERE status = 'active') AS users_active,
    (SELECT max(updated_at) FROM public.users) AS users_last_change,
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT count(*) FROM public.employees WHERE employment_status = 'active') AS employees_active,
    (SELECT max(updated_at) FROM public.employees) AS employees_last_change;

SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_i', true) AS tenant \gset
SELECT :'tenant' AS organization,
    (SELECT count(*) FROM public.departments) AS departments,
    (SELECT max(updated_at) FROM public.departments) AS departments_last_change,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT count(*) FROM public.users WHERE status = 'active') AS users_active,
    (SELECT max(updated_at) FROM public.users) AS users_last_change,
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT count(*) FROM public.employees WHERE employment_status = 'active') AS employees_active,
    (SELECT max(updated_at) FROM public.employees) AS employees_last_change;

\x off
\echo ''
\echo '=== S2: Rizz Tech (h2h001) details ==='
SELECT pg_catalog.set_config('app.current_organization_id', 'h2h001', true) AS tenant \gset

\echo '--- S2a: COMPANY_ADMIN account(s) - status and last change only (no name, no e-mail) ---'
SELECT u.user_id, r.role_code, u.status, u.updated_at AS last_change,
       EXISTS (SELECT 1 FROM public.employees e WHERE e.user_id = u.user_id) AS has_employee_record
FROM public.users u JOIN public.roles r ON r.role_id = u.role_id
WHERE r.role_code = 'COMPANY_ADMIN'
ORDER BY u.user_id;

\echo '--- S2b: D2V test departments (none before the test run) ---'
SELECT d.department_name, d.description, d.status
FROM public.departments d
WHERE pg_catalog.upper(d.department_name) LIKE 'D2V%'
ORDER BY d.department_name;

\echo '--- S2c: D2V test employees and their logins (none before the test run) ---'
SELECT e.employee_code, e.full_name, r.role_code, e.employment_status, u.status AS login_status,
       d.department_name, m.employee_code AS manager_code, e.designation,
       pg_catalog.to_char(e.joining_date, 'YYYY-MM-DD') AS joining_date, u.email,
       (u.full_name = e.full_name) AS login_name_matches,
       (u.password_hash LIKE '$argon2id$v=19$m=19456,t=2,p=1$%') AS password_is_argon2id
FROM public.employees e
LEFT JOIN public.users u ON u.user_id = e.user_id
LEFT JOIN public.roles r ON r.role_id = u.role_id
LEFT JOIN public.departments d ON d.department_id = e.department_id
LEFT JOIN public.employees m ON m.employee_id = e.manager_employee_id
WHERE pg_catalog.upper(e.employee_code) LIKE 'D2V%'
ORDER BY e.employee_code;

\echo '--- S2d: checks (YES expected after the test run; before it, D2V counts are 0) ---'
SELECT
    (SELECT count(*) FROM public.departments WHERE pg_catalog.upper(department_name) LIKE 'D2V%') AS d2v_departments,
    (SELECT count(*) FROM public.employees WHERE pg_catalog.upper(employee_code) LIKE 'D2V%') AS d2v_employees,
    (SELECT count(*) FROM public.users WHERE email LIKE 'd2v.%') AS d2v_logins,
    (SELECT count(*) FROM public.users u WHERE u.email LIKE 'd2v.%'
        AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.user_id = u.user_id)) AS d2v_logins_without_employee,
    (SELECT count(*) FROM public.users WHERE email = 'd2v.probe@example.test') AS refused_probe_logins;

ROLLBACK;
\echo '=== DONE: read-only snapshot finished with ROLLBACK (nothing was changed) ==='
