-- =============================================================================
-- test_seed_synthetic.sql  -  synthetic data for the employee UUID migration test
--
-- ONLY for the disposable database ai_call_uuid_migration_test. Refuses to run anywhere else, as a
-- superuser, under SET ROLE, or when the test organizations already contain data. Everything is
-- fabricated ("UUID Test ...", @example.test); no real person, password or recording exists.
-- Run it on the ORIGINAL schema (migrations 001-014 applied, 015 NOT yet), as the table owner.
--
--   psql -X -v ON_ERROR_STOP=1 -h localhost -p 5432 -U m1s_migrator -d ai_call_uuid_migration_test \
--        -f database/uuid_migration/test_seed_synthetic.sql
--
-- Shape (what the migration must preserve):
--   uuidtest_org_a  7 employees: a manager of a manager (A-001 <- A-002 <- A-003/A-004/A-006), an inactive
--                   employee (A-005), employees WITHOUT a login (A-006, A-007), one without a manager;
--                   plus a company-admin login with no employee record; 2 recordings per employee with a login
--   uuidtest_org_b  3 employees; B uses the SAME employee code 'UT-A-003' as organization A; 1 recording each
-- FORCE ROW LEVEL SECURITY binds the owner too, so each organization is set before its rows are written.
-- =============================================================================
\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\set ut_hash '$argon2id$v=19$m=19456,t=2,p=1$TmMYaUtK4XZbGDU/3RZEcA$WwNH7yQ8xBa3W1/np0Kq8NTNnr+tmeeZ72mXo6rQdQo'

BEGIN;

DO $guard$
BEGIN
    IF pg_catalog.current_database() <> 'ai_call_uuid_migration_test' THEN
        RAISE EXCEPTION 'UUID SEED: BLOCKED - connect to ai_call_uuid_migration_test only (connected to %)', pg_catalog.current_database();
    END IF;
    IF session_user <> current_user THEN
        RAISE EXCEPTION 'UUID SEED: BLOCKED - do not run under SET ROLE';
    END IF;
    IF COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = session_user), true) THEN
        RAISE EXCEPTION 'UUID SEED: BLOCKED - superuser sessions are prohibited';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_tables t
                    WHERE t.schemaname = 'public' AND t.tablename IN ('roles', 'organizations', 'users', 'departments', 'employees', 'call_recordings', 'call_categories', 'product_services')
                    GROUP BY t.tableowner HAVING count(*) = 8 AND t.tableowner = session_user) THEN
        RAISE EXCEPTION 'UUID SEED: BLOCKED - run as the owner of the application tables';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname IN ('employee_uuid', 'legacy_employee_id') AND NOT attisdropped) THEN
        RAISE EXCEPTION 'UUID SEED: BLOCKED - the schema is already migrated; seed on the original BIGINT schema';
    END IF;
END
$guard$;

DO $fresh$
DECLARE v_org text;
BEGIN
    FOREACH v_org IN ARRAY ARRAY['uuidtest_org_a', 'uuidtest_org_b'] LOOP
        PERFORM pg_catalog.set_config('app.current_organization_id', v_org, true);
        IF EXISTS (SELECT 1 FROM public.organizations) OR EXISTS (SELECT 1 FROM public.users) OR EXISTS (SELECT 1 FROM public.employees) THEN
            RAISE EXCEPTION 'UUID SEED: BLOCKED - data for organization % already exists', v_org;
        END IF;
    END LOOP;
    PERFORM pg_catalog.set_config('app.current_organization_id', '', true);
END
$fresh$;

INSERT INTO public.roles (role_code, role_name, description)
VALUES ('SUPER_ADMIN', 'Super Admin', 'test'), ('COMPANY_ADMIN', 'Company Admin / CEO', 'test'),
       ('MANAGER', 'Manager / Team Leader', 'test'), ('EMPLOYEE', 'Telecaller / Employee', 'test')
ON CONFLICT (role_code) DO NOTHING;

-- =============================== Organization A ===============================
SELECT pg_catalog.set_config('app.current_organization_id', 'uuidtest_org_a', true) AS ctx \gset
INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('uuidtest_org_a', 'UUID Test Org A', 'UUID-TEST-A', 'active');

INSERT INTO public.departments (organization_id, department_name) VALUES ('uuidtest_org_a', 'UUID Test Sales A'), ('uuidtest_org_a', 'UUID Test Support A');
INSERT INTO public.call_categories (organization_id, category_name) VALUES ('uuidtest_org_a', 'UUID Test Sales Call A'), ('uuidtest_org_a', 'UUID Test Follow-up A');
INSERT INTO public.product_services (organization_id, product_service_name) VALUES ('uuidtest_org_a', 'UUID Test Product A'), ('uuidtest_org_a', 'UUID Test Service A');

INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT 'uuidtest_org_a', r.role_id, v.full_name, v.email, :'ut_hash', v.status
FROM (VALUES
    ('UUID Test Admin A',    'uuid.admin.a@example.test',   'COMPANY_ADMIN', 'active'),
    ('UUID Test Manager A1', 'uuid.manager.a1@example.test','MANAGER',       'active'),
    ('UUID Test Manager A2', 'uuid.manager.a2@example.test','MANAGER',       'active'),
    ('UUID Test Employee A3','uuid.employee.a3@example.test','EMPLOYEE',     'active'),
    ('UUID Test Employee A4','uuid.employee.a4@example.test','EMPLOYEE',     'active'),
    ('UUID Test Employee A5','uuid.employee.a5@example.test','EMPLOYEE',     'inactive')
) AS v(full_name, email, role_code, status)
JOIN public.roles r ON r.role_code = v.role_code;

-- A-006 and A-007 have no login (user_id NULL). The company admin has no employee record.
INSERT INTO public.employees (organization_id, user_id, department_id, employee_code, full_name, designation, employment_status, joining_date)
SELECT 'uuidtest_org_a', u.user_id, d.department_id, v.code, v.full_name, v.designation, v.status, DATE '2026-01-05'
FROM (VALUES
    ('UT-A-001', 'uuid.manager.a1@example.test',  'UUID Test Sales A',   'UUID Test Manager A1',  'Head',  'active'),
    ('UT-A-002', 'uuid.manager.a2@example.test',  'UUID Test Sales A',   'UUID Test Manager A2',  'Lead',  'active'),
    ('UT-A-003', 'uuid.employee.a3@example.test', 'UUID Test Sales A',   'UUID Test Employee A3', 'Agent', 'active'),
    ('UT-A-004', 'uuid.employee.a4@example.test', 'UUID Test Support A', 'UUID Test Employee A4', 'Agent', 'active'),
    ('UT-A-005', 'uuid.employee.a5@example.test', 'UUID Test Support A', 'UUID Test Employee A5', 'Agent', 'inactive'),
    ('UT-A-006', NULL,                            'UUID Test Sales A',   'UUID Test Employee A6', 'Agent', 'active'),
    ('UT-A-007', NULL,                            NULL,                  'UUID Test Employee A7', NULL,    'active')
) AS v(code, email, dept, full_name, designation, status)
LEFT JOIN public.users u ON u.email = v.email AND u.organization_id = 'uuidtest_org_a'
LEFT JOIN public.departments d ON d.department_name = v.dept AND d.organization_id = 'uuidtest_org_a';

-- Reporting lines, set with the ORIGINAL BIGINT column: A-001 <- A-002 <- {A-003, A-004, A-006}; A-001 <- A-005.
UPDATE public.employees e SET manager_employee_id = m.employee_id
FROM public.employees m, (VALUES ('UT-A-002','UT-A-001'), ('UT-A-003','UT-A-002'), ('UT-A-004','UT-A-002'), ('UT-A-006','UT-A-002'), ('UT-A-005','UT-A-001')) AS l(child, parent)
WHERE e.organization_id = 'uuidtest_org_a' AND m.organization_id = 'uuidtest_org_a' AND e.employee_code = l.child AND m.employee_code = l.parent;

INSERT INTO public.call_recordings (organization_id, employee_id, uploaded_by_user_id, original_filename, recording_date, customer_reference,
    category_id, product_service_id, consent_declared_at, consent_version, storage_provider, storage_bucket, storage_key,
    mime_type, file_extension, file_size_bytes, file_sha256, upload_status, uploaded_at, recording_status)
SELECT 'uuidtest_org_a', e.employee_id, e.user_id, 'uuid-test-' || e.employee_code || '-' || n || '.mp3', DATE '2026-02-01' + n,
       'UUID-REF-' || e.employee_code || '-' || n,
       (SELECT min(category_id) FROM public.call_categories WHERE organization_id = 'uuidtest_org_a'),
       (SELECT min(product_service_id) FROM public.product_services WHERE organization_id = 'uuidtest_org_a'),
       TIMESTAMPTZ '2026-02-01 10:00+05:30', 'v1', 'rustfs', 'uuid-test-bucket',
       'uuidtest_org_a/' || e.employee_code || '/' || n || '.mp3', 'audio/mpeg', 'mp3', 1000 + n,
       md5(e.employee_code || n::text) || md5(n::text || e.employee_code), 'uploaded', TIMESTAMPTZ '2026-02-01 10:05+05:30', 'uploaded'
FROM public.employees e CROSS JOIN generate_series(1, 2) AS n
WHERE e.organization_id = 'uuidtest_org_a' AND e.user_id IS NOT NULL;

-- =============================== Organization B ===============================
SELECT pg_catalog.set_config('app.current_organization_id', 'uuidtest_org_b', true) AS ctx \gset
INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('uuidtest_org_b', 'UUID Test Org B', 'UUID-TEST-B', 'active');
INSERT INTO public.departments (organization_id, department_name) VALUES ('uuidtest_org_b', 'UUID Test Sales B');
INSERT INTO public.call_categories (organization_id, category_name) VALUES ('uuidtest_org_b', 'UUID Test Sales Call B');
INSERT INTO public.product_services (organization_id, product_service_name) VALUES ('uuidtest_org_b', 'UUID Test Product B');

INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT 'uuidtest_org_b', r.role_id, v.full_name, v.email, :'ut_hash', 'active'
FROM (VALUES
    ('UUID Test Manager B1',  'uuid.manager.b1@example.test',  'MANAGER'),
    ('UUID Test Employee B2', 'uuid.employee.b2@example.test', 'EMPLOYEE'),
    ('UUID Test Employee B3', 'uuid.employee.b3@example.test', 'EMPLOYEE')
) AS v(full_name, email, role_code)
JOIN public.roles r ON r.role_code = v.role_code;

-- B-003 deliberately reuses the employee code 'UT-A-003' that organization A also has.
INSERT INTO public.employees (organization_id, user_id, department_id, employee_code, full_name, employment_status)
SELECT 'uuidtest_org_b', u.user_id, (SELECT min(department_id) FROM public.departments WHERE organization_id = 'uuidtest_org_b'), v.code, u.full_name, 'active'
FROM (VALUES ('UT-B-001', 'uuid.manager.b1@example.test'), ('UT-B-002', 'uuid.employee.b2@example.test'), ('UT-A-003', 'uuid.employee.b3@example.test')) AS v(code, email)
JOIN public.users u ON u.email = v.email AND u.organization_id = 'uuidtest_org_b';

UPDATE public.employees e SET manager_employee_id = m.employee_id
FROM public.employees m
WHERE e.organization_id = 'uuidtest_org_b' AND m.organization_id = 'uuidtest_org_b' AND m.employee_code = 'UT-B-001' AND e.employee_code IN ('UT-B-002', 'UT-A-003');

INSERT INTO public.call_recordings (organization_id, employee_id, uploaded_by_user_id, original_filename, recording_date,
    category_id, product_service_id, consent_declared_at, consent_version, storage_provider, storage_bucket, storage_key,
    mime_type, file_extension, file_size_bytes, file_sha256, upload_status, uploaded_at, recording_status)
SELECT 'uuidtest_org_b', e.employee_id, e.user_id, 'uuid-test-b-' || e.employee_code || '.wav', DATE '2026-02-10',
       (SELECT min(category_id) FROM public.call_categories WHERE organization_id = 'uuidtest_org_b'),
       (SELECT min(product_service_id) FROM public.product_services WHERE organization_id = 'uuidtest_org_b'),
       TIMESTAMPTZ '2026-02-10 10:00+05:30', 'v1', 'rustfs', 'uuid-test-bucket', 'uuidtest_org_b/' || e.employee_code || '/1.wav',
       'audio/wav', 'wav', 2000, md5('b' || e.employee_code) || md5(e.employee_code || 'b'), 'uploaded', TIMESTAMPTZ '2026-02-10 10:05+05:30', 'uploaded'
FROM public.employees e WHERE e.organization_id = 'uuidtest_org_b';

-- ================================ Postconditions ================================
DO $post$
DECLARE
    v_expected CONSTANT jsonb := '{"uuidtest_org_a": {"employees": 7, "managed": 5, "recordings": 10, "users": 6},
                                   "uuidtest_org_b": {"employees": 3, "managed": 2, "recordings": 3,  "users": 3}}';
    v_org text; v_e bigint; v_m bigint; v_r bigint; v_u bigint;
BEGIN
    FOR v_org IN SELECT pg_catalog.jsonb_object_keys(v_expected) LOOP
        PERFORM pg_catalog.set_config('app.current_organization_id', v_org, true);
        SELECT count(*) INTO v_e FROM public.employees;
        SELECT count(*) INTO v_m FROM public.employees WHERE manager_employee_id IS NOT NULL;
        SELECT count(*) INTO v_r FROM public.call_recordings;
        SELECT count(*) INTO v_u FROM public.users;
        IF v_e <> (v_expected -> v_org ->> 'employees')::bigint OR v_m <> (v_expected -> v_org ->> 'managed')::bigint
           OR v_r <> (v_expected -> v_org ->> 'recordings')::bigint OR v_u <> (v_expected -> v_org ->> 'users')::bigint THEN
            RAISE EXCEPTION 'UUID SEED: postcondition failed for % (employees %, managed %, recordings %, users %)', v_org, v_e, v_m, v_r, v_u;
        END IF;
    END LOOP;
    PERFORM pg_catalog.set_config('app.current_organization_id', '', true);
END
$post$;

COMMIT;
\echo 'UUID SEED: done (org A: 7 employees, 10 recordings; org B: 3 employees, 3 recordings)'
