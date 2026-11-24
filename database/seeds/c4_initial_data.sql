-- =============================================================================
-- c4_initial_data.sql  -  C4 initial data for the SCRATCH database ai_call_m1_scratch
--
-- Creates, in ONE transaction:
--   * the 38 approved permissions and the 42 approved role-permission mappings
--     (C4 Phase 2 catalogue, owner approval 2026-11-24): permission_name is the approved
--     text, description is the approved SRS reference;
--   * the organization Rizz Tech: h2h001 / h2h2026 / active, contact fields left empty.
-- Reuses the 4 existing role rows unchanged (owner decision D1: code, name and description
-- must match exactly, otherwise nothing is changed). Call categories and products/services
-- are DEFERRED (owner decision). No user, employee, Y4 row or role row is created or changed.
--
-- Run ONCE, by the owner, from the project root, as the scratch table owner m1s_migrator,
-- and only after the separate database approval (B1):
--   psql -X -v ON_ERROR_STOP=1 -h localhost -p 5432 -U m1s_migrator -d ai_call_m1_scratch -f database/seeds/c4_initial_data.sql
-- Exit code 0: DONE. Exit code 3: refused or failed; the transaction is discarded and nothing
-- is saved. A second run is refused ("C4 data already present").
--
-- Protection (C4 Stage 3 corrections 1 and 2): only the table owner can insert into these
-- tables. The guards below check the database, the exact login, ownership and privileges of
-- every table this file changes, and the RLS state of organizations. Forced RLS requires the
-- h2h001 tenant setting for the organization insert: RLS checks consistency there, the guards
-- and privileges provide the protection. This file never changes schema, privileges, roles or
-- RLS (enforced by tests/unit/c4-seed-static.test.ts).
-- =============================================================================
\set ON_ERROR_STOP on

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Guards: database, login, no superuser / BYPASSRLS / SET ROLE, ownership and privileges
--    of every table this file changes, and the RLS state of organizations
-- -----------------------------------------------------------------------------
DO $guard$
DECLARE
    v_me oid := (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = session_user);
BEGIN
    IF pg_catalog.current_database() <> 'ai_call_m1_scratch' THEN
        RAISE EXCEPTION 'C4 SEED REFUSED: wrong database - nothing was changed';
    END IF;
    IF session_user::text <> 'm1s_migrator' OR current_user::text <> session_user::text THEN
        RAISE EXCEPTION 'C4 SEED REFUSED: must run as m1s_migrator without SET ROLE - nothing was changed';
    END IF;
    IF (SELECT r.rolsuper OR r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.oid = v_me) THEN
        RAISE EXCEPTION 'C4 SEED REFUSED: superuser or BYPASSRLS login - nothing was changed';
    END IF;
    -- Ownership of EVERY table this seed modifies (correction 2)
    IF (SELECT count(*) FROM pg_catalog.pg_class c
        WHERE c.oid IN ('public.permissions'::regclass, 'public.role_permissions'::regclass, 'public.organizations'::regclass)
          AND c.relowner = v_me) <> 3 THEN
        RAISE EXCEPTION 'C4 SEED REFUSED: m1s_migrator must own permissions, role_permissions and organizations - nothing was changed';
    END IF;
    -- Privileges checked ONE AT A TIME (a comma list would mean "any of them")
    IF NOT (pg_catalog.has_table_privilege(v_me, 'public.permissions', 'INSERT')
        AND pg_catalog.has_table_privilege(v_me, 'public.permissions', 'SELECT')
        AND pg_catalog.has_table_privilege(v_me, 'public.role_permissions', 'INSERT')
        AND pg_catalog.has_table_privilege(v_me, 'public.role_permissions', 'SELECT')
        AND pg_catalog.has_table_privilege(v_me, 'public.organizations', 'INSERT')
        AND pg_catalog.has_table_privilege(v_me, 'public.organizations', 'SELECT')
        AND pg_catalog.has_table_privilege(v_me, 'public.roles', 'SELECT')) THEN
        RAISE EXCEPTION 'C4 SEED REFUSED: a required INSERT or SELECT privilege is missing - nothing was changed';
    END IF;
    -- The RLS state the seed relies on, read from the catalog at run time (correction 1)
    IF NOT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_catalog.pg_class c
            WHERE c.oid = 'public.organizations'::regclass)
       OR (SELECT count(*) FROM pg_catalog.pg_policy p
           WHERE p.polrelid = 'public.organizations'::regclass AND p.polcmd = '*'
             AND p.polname IN ('organizations_tenant_guard', 'organizations_tenant_access')) <> 2 THEN
        RAISE EXCEPTION 'C4 SEED REFUSED: organizations RLS is not enabled+forced with its 2 policies - nothing was changed';
    END IF;
END
$guard$;

-- -----------------------------------------------------------------------------
-- 2. Decision D1: exactly the 4 approved role definitions (code, name and description)
-- -----------------------------------------------------------------------------
DO $d1$
DECLARE
    v_total integer;
    v_matching integer;
BEGIN
    SELECT count(*) INTO v_total FROM public.roles;
    SELECT count(*) INTO v_matching
    FROM public.roles r
    JOIN (VALUES
        ('SUPER_ADMIN', 'Super Admin', 'Manages the whole platform (SRS 2.1)'),
        ('COMPANY_ADMIN', 'Company Admin / CEO', 'Manages one organization (SRS 2.2)'),
        ('MANAGER', 'Manager / Team Leader', 'Manages assigned team members (SRS 2.3)'),
        ('EMPLOYEE', 'Telecaller / Employee', 'Uploads recordings and views own results (SRS 2.4)')
    ) AS d1(role_code, role_name, description)
      ON d1.role_code = r.role_code
     AND d1.role_name = r.role_name
     AND d1.description IS NOT DISTINCT FROM r.description;
    IF v_total <> 4 OR v_matching <> 4 THEN
        RAISE EXCEPTION 'C4 SEED REFUSED: the role definitions differ from the approved D1 values - nothing was changed';
    END IF;
END
$d1$;

-- -----------------------------------------------------------------------------
-- 3. Tenant setting for THIS transaction only: forced RLS on organizations requires it
-- -----------------------------------------------------------------------------
SELECT pg_catalog.set_config('app.current_organization_id', 'h2h001', true) AS c4_tenant \gset

-- -----------------------------------------------------------------------------
-- 4. Refuse a second run (owner decision N3)
-- -----------------------------------------------------------------------------
DO $repeat$
BEGIN
    IF EXISTS (SELECT 1 FROM public.permissions)
       OR EXISTS (SELECT 1 FROM public.role_permissions)
       OR EXISTS (SELECT 1 FROM public.organizations WHERE organization_id = 'h2h001') THEN
        RAISE EXCEPTION 'C4 SEED REFUSED: C4 data already present - nothing was changed';
    END IF;
END
$repeat$;

-- -----------------------------------------------------------------------------
-- 5. The 38 approved permissions
-- -----------------------------------------------------------------------------
INSERT INTO public.permissions (permission_code, permission_name, description)
VALUES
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
    ('recordings.download', 'Download authorized company recordings', 'SRS 4.3, 15');

-- -----------------------------------------------------------------------------
-- 6. The 42 approved role-permission mappings, joined by role code and permission code
--    (a pair that matches no row would be missing; the post-checks count exactly 42)
-- -----------------------------------------------------------------------------
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM (VALUES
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
) AS m(role_code, permission_code)
JOIN public.roles r ON r.role_code = m.role_code
JOIN public.permissions p ON p.permission_code = m.permission_code;

-- -----------------------------------------------------------------------------
-- 7. Rizz Tech, under the h2h001 tenant setting that forced RLS requires
--    (RLS checks consistency here; the guards and privileges above provide the protection)
-- -----------------------------------------------------------------------------
INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('h2h001', 'Rizz Tech', 'h2h2026', 'active');

-- -----------------------------------------------------------------------------
-- 8. Post-checks before COMMIT: any difference raises an error and nothing is saved
-- -----------------------------------------------------------------------------
DO $post$
BEGIN
    IF (SELECT count(*) FROM public.permissions) <> 38 THEN
        RAISE EXCEPTION 'C4 SEED FAILED: expected exactly 38 permissions - nothing was changed';
    END IF;
    IF (SELECT count(*) FROM public.role_permissions) <> 42 THEN
        RAISE EXCEPTION 'C4 SEED FAILED: expected exactly 42 role-permission mappings - nothing was changed';
    END IF;
    IF (SELECT pg_catalog.string_agg(r.role_code || '=' || x.mapped, ',' ORDER BY r.role_code)
        FROM (SELECT rp.role_id, count(*) AS mapped FROM public.role_permissions rp GROUP BY rp.role_id) AS x
        JOIN public.roles r ON r.role_id = x.role_id)
       IS DISTINCT FROM 'COMPANY_ADMIN=18,EMPLOYEE=7,MANAGER=9,SUPER_ADMIN=8' THEN
        RAISE EXCEPTION 'C4 SEED FAILED: the per-role mapping counts differ from 8/18/9/7 - nothing was changed';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.organizations
                   WHERE organization_id = 'h2h001' AND company_name = 'Rizz Tech' AND organization_code = 'h2h2026'
                     AND status = 'active' AND contact_person IS NULL AND phone IS NULL AND email IS NULL) THEN
        RAISE EXCEPTION 'C4 SEED FAILED: the Rizz Tech row is not exactly as approved - nothing was changed';
    END IF;
    IF NOT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_catalog.pg_class c
            WHERE c.oid = 'public.organizations'::regclass)
       OR (SELECT count(*) FROM pg_catalog.pg_policy p
           WHERE p.polrelid = 'public.organizations'::regclass AND p.polcmd = '*'
             AND p.polname IN ('organizations_tenant_guard', 'organizations_tenant_access')) <> 2
       OR (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.permissions'::regclass)
       OR (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.role_permissions'::regclass) THEN
        RAISE EXCEPTION 'C4 SEED FAILED: the RLS state changed - nothing was changed';
    END IF;
END
$post$;

COMMIT;

\echo 'C4 SEED: DONE - 38 permissions, 42 role-permission mappings and the organization h2h001 (Rizz Tech) were created. Scratch only.'
