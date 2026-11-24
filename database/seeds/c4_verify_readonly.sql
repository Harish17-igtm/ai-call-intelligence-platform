-- =============================================================================
-- c4_verify_readonly.sql  -  READ-ONLY verification of the C4 initial data
--                             (SCRATCH database ai_call_m1_scratch only)
--
-- Run as m1s_app (the application login), from the project root: after the C4 seed (B1), and
-- again after the first-administrator tool (B2):
--   psql -X -v ON_ERROR_STOP=1 -P pager=off -h localhost -p 5432 -U m1s_app -d ai_call_m1_scratch -f database/seeds/c4_verify_readonly.sql
--
-- Everything runs in a READ ONLY transaction that ends with ROLLBACK, so nothing can change.
-- RLS is never bypassed: the tenant setting h2h001 is set for this transaction only.
-- Prints only check ids, YES / NO / INFO / N/A and counts: never a password, hash, email or
-- phone number. The approved lists below must stay identical to c4_initial_data.sql
-- (checked by tests/unit/c4-seed-static.test.ts).
-- =============================================================================
\set ON_ERROR_STOP on

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $guard$
BEGIN
    IF pg_catalog.current_database() <> 'ai_call_m1_scratch'
       OR session_user::text <> 'm1s_app'
       OR (SELECT r.rolsuper OR r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname = session_user) THEN
        RAISE EXCEPTION 'C4 VERIFY REFUSED: wrong database or login - nothing was read';
    END IF;
END
$guard$;

SELECT pg_catalog.set_config('app.current_organization_id', 'h2h001', true) AS c4_tenant \gset

\echo '=== C4 read-only verification (YES = as approved; INFO = for information; N/A = not applicable yet) ==='

WITH
approved_roles(role_code, role_name, description) AS (VALUES
    ('SUPER_ADMIN', 'Super Admin', 'Manages the whole platform (SRS 2.1)'),
    ('COMPANY_ADMIN', 'Company Admin / CEO', 'Manages one organization (SRS 2.2)'),
    ('MANAGER', 'Manager / Team Leader', 'Manages assigned team members (SRS 2.3)'),
    ('EMPLOYEE', 'Telecaller / Employee', 'Uploads recordings and views own results (SRS 2.4)')
),
approved_permissions(permission_code, permission_name, description) AS (VALUES
    ('platform.organizations.read', 'View registered organizations', 'SRS 2.1'),
    ('platform.organizations.manage', 'Create and manage company accounts', 'SRS 2.1, 22.1'),
    ('platform.organizations.status', 'Activate or deactivate organizations', 'SRS 2.1'),
    ('platform.subscriptions.manage', 'Manage subscription plans', 'SRS 2.1, 13'),
    ('platform.usage.read', 'Monitor system usage', 'SRS 2.1'),
    ('platform.ai_limits.manage', 'Manage AI processing limits', 'SRS 2.1'),
    ('platform.analytics.read', 'View system-level analytics', 'SRS 2.1'),
    ('platform.config.manage', 'Manage platform configurations', 'SRS 2.1'),
    ('dashboard.company.read', 'Access the company dashboard', 'SRS 2.2, 10'),
    ('departments.manage', 'Create and manage departments', 'SRS 2.2, 15'),
    ('employees.read.all', 'View all employees', 'SRS 2.2'),
    ('employees.create', 'Add employees and their logins', 'SRS 2.2, 22.1'),
    ('employees.update', 'Edit employees, including deactivation', 'SRS 2.2'),
    ('employees.assign_manager', 'Assign reporting managers', 'SRS 2.2'),
    ('recordings.read.all', 'View and play company recordings', 'SRS 2.2, 4.3'),
    ('analysis.read.all', 'View AI analysis reports', 'SRS 2.2, 10, 11'),
    ('performance.compare', 'Compare employee performance', 'SRS 2.2, 9, 10'),
    ('reports.export', 'Export reports (PDF, Excel, CSV)', 'SRS 2.2, 11, 22.11'),
    ('evaluation.criteria.manage', 'Configure evaluation criteria', 'SRS 2.2, 6, 15'),
    ('retention.manage', 'Manage retention policies', 'SRS 2.2, 15, 18'),
    ('organization.settings.read', 'View organization settings', 'SRS 15'),
    ('organization.settings.update', 'Update company profile and preferences', 'SRS 15'),
    ('organization.access.manage', 'Configure employee, download and report access', 'SRS 15'),
    ('employees.read.team', 'View assigned team members', 'SRS 2.3'),
    ('recordings.read.team', 'Access team recordings', 'SRS 2.3, 3'),
    ('analysis.read.team', 'Review the team''s AI analysis', 'SRS 2.3'),
    ('performance.read.team', 'Monitor team performance', 'SRS 2.3'),
    ('feedback.create', 'Provide feedback', 'SRS 2.3'),
    ('training.identify', 'Identify training requirements', 'SRS 2.3'),
    ('reports.generate.team', 'Generate team reports on screen', 'SRS 2.3, 11'),
    ('recordings.upload', 'Upload recordings with a customer reference', 'SRS 2.4, 3, 4.1'),
    ('recordings.read.own', 'View personal upload history', 'SRS 2.4'),
    ('analysis.read.own', 'Own AI reports, if company policy allows', 'SRS 2.4'),
    ('performance.read.own', 'Own performance statistics', 'SRS 2.4, 9'),
    ('recommendations.read.own', 'Track improvement recommendations', 'SRS 2.4'),
    ('auth.session', 'Sign in and view own profile', 'SRS 2.4, 3'),
    ('notifications.read.own', 'View own notifications', 'SRS 14'),
    ('recordings.download', 'Download authorized company recordings', 'SRS 4.3, 15')
),
approved_mappings(role_code, permission_code) AS (VALUES
    ('SUPER_ADMIN', 'platform.organizations.read'),
    ('SUPER_ADMIN', 'platform.organizations.manage'),
    ('SUPER_ADMIN', 'platform.organizations.status'),
    ('SUPER_ADMIN', 'platform.subscriptions.manage'),
    ('SUPER_ADMIN', 'platform.usage.read'),
    ('SUPER_ADMIN', 'platform.ai_limits.manage'),
    ('SUPER_ADMIN', 'platform.analytics.read'),
    ('SUPER_ADMIN', 'platform.config.manage'),
    ('COMPANY_ADMIN', 'dashboard.company.read'),
    ('COMPANY_ADMIN', 'departments.manage'),
    ('COMPANY_ADMIN', 'employees.read.all'),
    ('COMPANY_ADMIN', 'employees.create'),
    ('COMPANY_ADMIN', 'employees.update'),
    ('COMPANY_ADMIN', 'employees.assign_manager'),
    ('COMPANY_ADMIN', 'recordings.read.all'),
    ('COMPANY_ADMIN', 'analysis.read.all'),
    ('COMPANY_ADMIN', 'performance.compare'),
    ('COMPANY_ADMIN', 'reports.export'),
    ('COMPANY_ADMIN', 'evaluation.criteria.manage'),
    ('COMPANY_ADMIN', 'retention.manage'),
    ('COMPANY_ADMIN', 'organization.settings.read'),
    ('COMPANY_ADMIN', 'organization.settings.update'),
    ('COMPANY_ADMIN', 'organization.access.manage'),
    ('COMPANY_ADMIN', 'auth.session'),
    ('COMPANY_ADMIN', 'notifications.read.own'),
    ('COMPANY_ADMIN', 'recordings.download'),
    ('MANAGER', 'employees.read.team'),
    ('MANAGER', 'recordings.read.team'),
    ('MANAGER', 'analysis.read.team'),
    ('MANAGER', 'performance.read.team'),
    ('MANAGER', 'feedback.create'),
    ('MANAGER', 'training.identify'),
    ('MANAGER', 'reports.generate.team'),
    ('MANAGER', 'auth.session'),
    ('MANAGER', 'notifications.read.own'),
    ('EMPLOYEE', 'recordings.upload'),
    ('EMPLOYEE', 'recordings.read.own'),
    ('EMPLOYEE', 'analysis.read.own'),
    ('EMPLOYEE', 'performance.read.own'),
    ('EMPLOYEE', 'recommendations.read.own'),
    ('EMPLOYEE', 'auth.session'),
    ('EMPLOYEE', 'notifications.read.own')
),
actual_mappings AS (
    SELECT r.role_code::text AS role_code, p.permission_code::text AS permission_code
    FROM public.role_permissions rp
    JOIN public.roles r ON r.role_id = rp.role_id
    JOIN public.permissions p ON p.permission_id = rp.permission_id
),
admins AS (
    SELECT u.user_id, u.status, u.password_hash
    FROM public.users u
    JOIN public.roles r ON r.role_id = u.role_id
    WHERE u.organization_id = 'h2h001' AND r.role_code = 'COMPANY_ADMIN'
),
admin_count AS (SELECT count(*) AS n FROM admins),
checks(id, result, item) AS (VALUES
    ('V01',
     CASE WHEN (SELECT count(*) FROM public.roles) = 4
               AND (SELECT count(*) FROM public.roles r JOIN approved_roles a
                    ON a.role_code = r.role_code AND a.role_name = r.role_name
                   AND a.description IS NOT DISTINCT FROM r.description) = 4
          THEN 'YES' ELSE 'NO' END,
     'roles: exactly the 4 approved D1 definitions (code, name, description)'),
    ('V02',
     CASE WHEN (SELECT count(*) FROM public.permissions) = 38
               AND NOT EXISTS (SELECT permission_code, permission_name, description FROM approved_permissions
                               EXCEPT
                               SELECT permission_code::text, permission_name::text, description FROM public.permissions)
          THEN 'YES' ELSE 'NO' END,
     'permissions: exactly the 38 approved codes, names and descriptions'),
    ('V03',
     CASE WHEN (SELECT count(*) FROM public.role_permissions) = 42
               AND NOT EXISTS (SELECT role_code, permission_code FROM approved_mappings
                               EXCEPT SELECT role_code, permission_code FROM actual_mappings)
               AND NOT EXISTS (SELECT role_code, permission_code FROM actual_mappings
                               EXCEPT SELECT role_code, permission_code FROM approved_mappings)
          THEN 'YES' ELSE 'NO' END,
     'role-permission mappings: exactly the 42 approved pairs'),
    ('V04',
     CASE WHEN (SELECT pg_catalog.string_agg(role_code || '=' || mapped, ',' ORDER BY role_code)
                FROM (SELECT role_code, count(*) AS mapped FROM actual_mappings GROUP BY role_code) AS x)
               = 'COMPANY_ADMIN=18,EMPLOYEE=7,MANAGER=9,SUPER_ADMIN=8'
          THEN 'YES' ELSE 'NO' END,
     'mappings per role: SUPER_ADMIN 8, COMPANY_ADMIN 18, MANAGER 9, EMPLOYEE 7'),
    ('V05',
     CASE WHEN NOT EXISTS (SELECT 1 FROM public.permissions WHERE permission_code ILIKE '%delete%')
          THEN 'YES' ELSE 'NO' END,
     'no permission code contains "delete" (owner decision Q6)'),
    ('V06',
     CASE WHEN (SELECT count(*) FROM public.organizations
                WHERE organization_id = 'h2h001' AND company_name = 'Rizz Tech' AND organization_code = 'h2h2026'
                  AND status = 'active' AND contact_person IS NULL AND phone IS NULL AND email IS NULL) = 1
          THEN 'YES' ELSE 'NO' END,
     'organization h2h001: Rizz Tech, code h2h2026, active, contact fields empty'),
    ('V07', 'INFO',
     'call categories in h2h001: ' || (SELECT count(*) FROM public.call_categories)::text || ' (deferred by owner decision)'),
    ('V08', 'INFO',
     'products/services in h2h001: ' || (SELECT count(*) FROM public.product_services)::text || ' (deferred by owner decision)'),
    ('V09',
     CASE (SELECT n FROM admin_count) WHEN 0 THEN 'INFO' WHEN 1 THEN 'YES' ELSE 'NO' END,
     'COMPANY_ADMIN accounts in h2h001: ' || (SELECT n FROM admin_count)::text || ' (0 before step B2, exactly 1 after)'),
    ('V10',
     CASE WHEN (SELECT n FROM admin_count) <> 1 THEN 'N/A'
          WHEN (SELECT status FROM admins) = 'active' THEN 'YES' ELSE 'NO' END,
     'the administrator account is active'),
    ('V11',
     CASE WHEN (SELECT n FROM admin_count) <> 1 THEN 'N/A'
          WHEN (SELECT password_hash FROM admins) LIKE '$argon2id$v=19$m=19456,t=2,p=1$%' THEN 'YES' ELSE 'NO' END,
     'the stored password hash is Argon2id with the approved parameters (the hash is never shown)'),
    ('V12',
     CASE WHEN (SELECT n FROM admin_count) <> 1 THEN 'N/A'
          WHEN NOT EXISTS (SELECT 1 FROM public.employees e JOIN admins a ON a.user_id = e.user_id) THEN 'YES' ELSE 'NO' END,
     'the administrator has no employee record (owner decision D2)'),
    ('V13',
     CASE WHEN (SELECT count(*) FROM pg_catalog.pg_class c
                WHERE c.oid IN ('public.organizations'::regclass, 'public.users'::regclass,
                                'public.call_categories'::regclass, 'public.product_services'::regclass)
                  AND c.relrowsecurity AND c.relforcerowsecurity) = 4
               AND (SELECT count(*) FROM pg_catalog.pg_policy p
                    WHERE p.polrelid IN ('public.organizations'::regclass, 'public.users'::regclass,
                                         'public.call_categories'::regclass, 'public.product_services'::regclass)) = 8
               AND NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.permissions'::regclass)
               AND NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.role_permissions'::regclass)
          THEN 'YES' ELSE 'NO' END,
     'RLS unchanged: enabled and forced with 2 policies on the 4 C4 tenant tables; none on permissions tables'),
    ('V14', 'INFO',
     'organizations in the whole database (statistics): '
       || COALESCE((SELECT s.n_live_tup FROM pg_catalog.pg_stat_user_tables s
                    WHERE s.relid = 'public.organizations'::regclass)::text, 'unknown')
       || ' (expected 5 after the seed: 4 Y4 test organizations + Rizz Tech)')
)
SELECT id, result, item FROM checks ORDER BY id;

ROLLBACK;
