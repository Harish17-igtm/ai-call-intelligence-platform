-- =============================================================================
-- y4-auth-fixtures.sql  -  Y4 Stage 5 login test data (SCRATCH DATABASE ONLY)
--
-- Creates FABRICATED test data for backend/tests/integration/auth.integration.test.ts:
--   * role codes, only if missing: SUPER_ADMIN, COMPANY_ADMIN, MANAGER, EMPLOYEE
--     (the four codes planned in database/seeds/README.md)
--   * 4 organizations, 11 users and 10 employee records, all named "Y4 Test ..."
--       y4_test_org_a  Y4-TEST-A  active     8 users (cases below), 7 employee records
--       y4_test_org_b  Y4-TEST-B  active     1 user with the SAME e-mail as in org A
--       y4_test_org_s  Y4-TEST-S  suspended  1 active user
--       y4_test_org_i  Y4-TEST-I  inactive   1 active user
-- Every test user has the same FABRICATED, test-only password. Its Argon2id hash (approved
-- parameters m=19456, t=2, p=1) is set below; the password itself is in the integration test.
-- None of this is a real account, and it must never be loaded into any other database.
--
-- Run ONCE, by the owner, from the backend folder, as the scratch table owner m1s_migrator
-- (never postgres or any other superuser):
--   psql -X -v ON_ERROR_STOP=1 -h localhost -p 5432 -U m1s_migrator -d ai_call_m1_scratch -f tests/integration/fixtures/y4-auth-fixtures.sql
--
-- One transaction: either every row is created or none. It refuses to run on any other
-- database, as a superuser, under SET ROLE, as a login that does not own the application
-- tables, or when any Y4 test organization already has data. Exit code 0 = done; 3 = refused
-- or failed (nothing was created).
--
-- Compatible with database/M1R_runtime_checks.sql: different identifiers, and that script
-- reuses existing role codes (ON CONFLICT DO NOTHING).
-- Removing this data later is a separate, approved step and is NOT part of this file.
-- =============================================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset pager off

\set y4_hash '$argon2id$v=19$m=19456,t=2,p=1$TmMYaUtK4XZbGDU/3RZEcA$WwNH7yQ8xBa3W1/np0Kq8NTNnr+tmeeZ72mXo6rQdQo'

BEGIN;

-- -----------------------------------------------------------------------------
-- Guards
-- -----------------------------------------------------------------------------
DO $guard$
BEGIN
    IF pg_catalog.current_database() <> 'ai_call_m1_scratch' THEN
        RAISE EXCEPTION 'Y4 FIXTURES: BLOCKED - connect to ai_call_m1_scratch only';
    END IF;
    IF session_user <> current_user THEN
        RAISE EXCEPTION 'Y4 FIXTURES: BLOCKED - do not run under SET ROLE';
    END IF;
    IF COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = session_user), true) THEN
        RAISE EXCEPTION 'Y4 FIXTURES: BLOCKED - superuser sessions are prohibited';
    END IF;
    IF NOT EXISTS (SELECT 1
                   FROM pg_catalog.pg_tables t
                   WHERE t.schemaname = 'public'
                     AND t.tablename IN ('roles', 'organizations', 'users', 'employees')
                   GROUP BY t.tableowner
                   HAVING count(*) = 4 AND t.tableowner = session_user) THEN
        RAISE EXCEPTION 'Y4 FIXTURES: BLOCKED - run as the owner of the application tables (m1s_migrator)';
    END IF;
END
$guard$;

-- The table owner is subject to FORCE ROW LEVEL SECURITY: rows are visible and insertable
-- only for the organization set in app.current_organization_id (transaction-local).
DO $fresh$
DECLARE
    v_org text;
BEGIN
    FOREACH v_org IN ARRAY ARRAY['y4_test_org_a', 'y4_test_org_b', 'y4_test_org_s', 'y4_test_org_i'] LOOP
        PERFORM pg_catalog.set_config('app.current_organization_id', v_org, true);
        IF EXISTS (SELECT 1 FROM public.organizations)
           OR EXISTS (SELECT 1 FROM public.users)
           OR EXISTS (SELECT 1 FROM public.employees) THEN
            RAISE EXCEPTION 'Y4 FIXTURES: BLOCKED - test data for organization % already exists', v_org;
        END IF;
    END LOOP;
    PERFORM pg_catalog.set_config('app.current_organization_id', '', true);
END
$fresh$;

-- -----------------------------------------------------------------------------
-- Roles (global reference data, no RLS)
-- -----------------------------------------------------------------------------
INSERT INTO public.roles (role_code, role_name, description)
VALUES ('SUPER_ADMIN',   'Super Admin',           'Manages the whole platform (SRS 2.1)'),
       ('COMPANY_ADMIN', 'Company Admin / CEO',   'Manages one organization (SRS 2.2)'),
       ('MANAGER',       'Manager / Team Leader', 'Manages assigned team members (SRS 2.3)'),
       ('EMPLOYEE',      'Telecaller / Employee', 'Uploads recordings and views own results (SRS 2.4)')
ON CONFLICT (role_code) DO NOTHING;

-- -----------------------------------------------------------------------------
-- Organization A (active): the main login cases
-- -----------------------------------------------------------------------------
SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_a', true) AS y4_ctx \gset

INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('y4_test_org_a', 'Y4 Test Org A', 'Y4-TEST-A', 'active');

INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT 'y4_test_org_a', r.role_id, v.full_name, v.email, :'y4_hash', v.status
FROM (VALUES
    ('Y4 Test Employee A',        'y4.employee@example.test',          'EMPLOYEE',      'active'),
    ('Y4 Test Company Admin A',   'y4.admin@example.test',             'COMPANY_ADMIN', 'active'),
    ('Y4 Test Manager A',         'y4.manager@example.test',           'MANAGER',       'active'),
    ('Y4 Test Inactive User',     'y4.inactive.user@example.test',     'EMPLOYEE',      'inactive'),
    ('Y4 Test Suspended User',    'y4.suspended.user@example.test',    'EMPLOYEE',      'suspended'),
    ('Y4 Test Inactive Employee', 'y4.inactive.employee@example.test', 'EMPLOYEE',      'active'),
    ('Y4 Test Collision Email',   'y4.collision@example.test',         'EMPLOYEE',      'active'),
    ('Y4 Test Collision Code',    'y4.collision.other@example.test',   'EMPLOYEE',      'active')
) AS v(full_name, email, role_code, status)
JOIN public.roles r ON r.role_code = v.role_code;

-- The company admin has NO employee record (allowed by the current rule).
-- 'y4.collision.other' has the employee code 'y4.collision@example.test', which equals another
-- user's e-mail in the same organization: a login with that identifier is ambiguous.
INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, employment_status)
SELECT 'y4_test_org_a', u.user_id, v.employee_code, u.full_name, v.employment_status
FROM (VALUES
    ('y4.employee@example.test',          'Y4-EMP-A-001',              'active'),
    ('y4.manager@example.test',           'Y4-EMP-A-002',              'active'),
    ('y4.inactive.user@example.test',     'Y4-EMP-A-003',              'active'),
    ('y4.suspended.user@example.test',    'Y4-EMP-A-004',              'active'),
    ('y4.inactive.employee@example.test', 'Y4-EMP-A-005',              'inactive'),
    ('y4.collision@example.test',         'Y4-EMP-A-006',              'active'),
    ('y4.collision.other@example.test',   'y4.collision@example.test', 'active')
) AS v(email, employee_code, employment_status)
JOIN public.users u ON u.email = v.email AND u.organization_id = 'y4_test_org_a';

-- -----------------------------------------------------------------------------
-- Organization B (active): the same e-mail as in organization A, a different account
-- -----------------------------------------------------------------------------
SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_b', true) AS y4_ctx \gset

INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('y4_test_org_b', 'Y4 Test Org B', 'Y4-TEST-B', 'active');

INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT 'y4_test_org_b', r.role_id, 'Y4 Test Employee B', 'y4.employee@example.test', :'y4_hash', 'active'
FROM public.roles r WHERE r.role_code = 'EMPLOYEE';

INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, employment_status)
SELECT 'y4_test_org_b', u.user_id, 'Y4-EMP-B-001', u.full_name, 'active'
FROM public.users u WHERE u.email = 'y4.employee@example.test' AND u.organization_id = 'y4_test_org_b';

-- -----------------------------------------------------------------------------
-- Organization S (suspended) and organization I (inactive): one active user each
-- -----------------------------------------------------------------------------
SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_s', true) AS y4_ctx \gset

INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('y4_test_org_s', 'Y4 Test Suspended Org', 'Y4-TEST-S', 'suspended');

INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT 'y4_test_org_s', r.role_id, 'Y4 Test Suspended Org User', 'y4.suspended.org.user@example.test', :'y4_hash', 'active'
FROM public.roles r WHERE r.role_code = 'EMPLOYEE';

INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, employment_status)
SELECT 'y4_test_org_s', u.user_id, 'Y4-EMP-S-001', u.full_name, 'active'
FROM public.users u WHERE u.email = 'y4.suspended.org.user@example.test' AND u.organization_id = 'y4_test_org_s';

SELECT pg_catalog.set_config('app.current_organization_id', 'y4_test_org_i', true) AS y4_ctx \gset

INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('y4_test_org_i', 'Y4 Test Inactive Org', 'Y4-TEST-I', 'inactive');

INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT 'y4_test_org_i', r.role_id, 'Y4 Test Inactive Org User', 'y4.inactive.org.user@example.test', :'y4_hash', 'active'
FROM public.roles r WHERE r.role_code = 'EMPLOYEE';

INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, employment_status)
SELECT 'y4_test_org_i', u.user_id, 'Y4-EMP-I-001', u.full_name, 'active'
FROM public.users u WHERE u.email = 'y4.inactive.org.user@example.test' AND u.organization_id = 'y4_test_org_i';

-- -----------------------------------------------------------------------------
-- Postconditions: exact counts and statuses per organization, else everything is rolled back
-- -----------------------------------------------------------------------------
DO $post$
DECLARE
    v_expected CONSTANT jsonb := '{
        "y4_test_org_a": {"users": 8, "employees": 7, "status": "active"},
        "y4_test_org_b": {"users": 1, "employees": 1, "status": "active"},
        "y4_test_org_s": {"users": 1, "employees": 1, "status": "suspended"},
        "y4_test_org_i": {"users": 1, "employees": 1, "status": "inactive"}
    }';
    v_org       text;
    v_users     bigint;
    v_employees bigint;
    v_status    text;
BEGIN
    IF (SELECT count(*) FROM public.roles
        WHERE role_code IN ('SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER', 'EMPLOYEE')) <> 4 THEN
        RAISE EXCEPTION 'Y4 FIXTURES: postcondition failed - role codes missing';
    END IF;
    FOR v_org IN SELECT pg_catalog.jsonb_object_keys(v_expected) LOOP
        PERFORM pg_catalog.set_config('app.current_organization_id', v_org, true);
        SELECT count(*) INTO v_users FROM public.users;
        SELECT count(*) INTO v_employees FROM public.employees;
        SELECT o.status INTO v_status FROM public.organizations o;
        IF v_users <> (v_expected -> v_org ->> 'users')::bigint
           OR v_employees <> (v_expected -> v_org ->> 'employees')::bigint
           OR v_status IS DISTINCT FROM (v_expected -> v_org ->> 'status') THEN
            RAISE EXCEPTION 'Y4 FIXTURES: postcondition failed for organization %', v_org;
        END IF;
    END LOOP;
    PERFORM pg_catalog.set_config('app.current_organization_id', '', true);
END
$post$;

COMMIT;

\echo 'Y4 FIXTURES: DONE - 4 test organizations (A active, B active, S suspended, I inactive), 11 test users, 10 employee records. Scratch only.'
