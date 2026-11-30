-- ============================================================================
-- Migration: 021_report_rizz_tech_employees.sql
-- Purpose:   Let an authorized PLATFORM OPERATOR (the dedicated platform login, e.g. in pgAdmin) read the Rizz Tech (h2h001) employee
--            list WITHOUT any table-level SELECT on employees and without touching tenant isolation:
--                SELECT * FROM public.report_rizz_tech_employees();
-- Depends on: 001-020 (employees, users, roles, departments, organizations, ai_call_platform, platform_provisioning_caller_ok()). PostgreSQL 18.
-- Rollback:  database/rollback/rollback_021_report_rizz_tech_employees.sql
--
-- Design (same pattern as migration 020):
--   * ONE SECURITY DEFINER function, owned by the migration owner (the table owner), fixed search_path, EXECUTE granted ONLY to
--     ai_call_platform (revoked from PUBLIC), refusing any caller whose LOGIN is not the dedicated platform identity
--     (platform_provisioning_caller_ok(): a login role with BYPASSRLS, member of ai_call_platform, not a member of ai_call_app;
--     a superuser is refused too).
--   * The function has NO arguments: the organization is a constant (h2h001) and is verified against its organization code (h2h2026),
--     so the caller can never choose another tenant. No dynamic SQL.
--   * Effective role: inside a SECURITY DEFINER function current_user is the OWNER (no BYPASSRLS), not the caller. The platform
--     login's BYPASSRLS does not apply, and FORCE ROW LEVEL SECURITY binds the owner, so the tenant policies stay in force: the
--     function sets app.current_organization_id itself (transaction-local, from the constant, never from caller input) and restores
--     the previous value before returning. The explicit WHERE organization_id = ... is a second filter on top of RLS.
--   * Output = the fields GET /api/employees already returns (employees.service.ts VIEW_SELECT). No password hash, no phone, no legacy ids.
--     users.email is included: the platform role can already read users.email (migration 019), so no new privilege is exposed.
--   * Audit rows are NOT written here (the audit trigger requires session_user = current_user, which a definer function cannot satisfy).
--   * No grant on any table is added or changed. Platform grants from 019 stay exactly as they are.
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>   (as the migration owner m1s_migrator, never as a superuser)
-- ============================================================================

CREATE FUNCTION public.report_rizz_tech_employees()
RETURNS TABLE (
    employee_id         uuid,
    employee_code       text,
    full_name           text,
    designation         text,
    joining_date        text,
    employment_status   text,
    user_id             bigint,
    email               text,
    account_status      text,
    role_code           text,
    department_id       bigint,
    department_name     text,
    manager_employee_id uuid,
    manager_full_name   text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    c_org  CONSTANT text := 'h2h001';
    c_code CONSTANT text := 'h2h2026';
    v_prev text;
BEGIN
    IF NOT public.platform_provisioning_caller_ok() THEN
        RAISE EXCEPTION 'Only the platform login may run this report' USING ERRCODE = 'insufficient_privilege';
    END IF;

    v_prev := pg_catalog.current_setting('app.current_organization_id', true);
    PERFORM pg_catalog.set_config('app.current_organization_id', c_org, true);

    IF NOT EXISTS (SELECT 1 FROM public.organizations o
                    WHERE o.organization_id = c_org AND lower(o.organization_code) = c_code) THEN
        PERFORM pg_catalog.set_config('app.current_organization_id', COALESCE(v_prev, ''), true);
        RAISE EXCEPTION 'organization % is not the expected Rizz Tech organization', c_org USING ERRCODE = 'P0002';
    END IF;

    RETURN QUERY
    SELECT e.employee_id,
           e.employee_code::text,
           e.full_name::text,
           e.designation::text,
           to_char(e.joining_date, 'YYYY-MM-DD'),
           e.employment_status::text,
           e.user_id,
           u.email::text,
           u.status::text,
           r.role_code::text,
           d.department_id,
           d.department_name::text,
           m.employee_id,
           m.full_name::text
      FROM public.employees e
      LEFT JOIN public.users u       ON u.user_id = e.user_id AND u.organization_id = e.organization_id
      LEFT JOIN public.roles r       ON r.role_id = u.role_id
      LEFT JOIN public.departments d ON d.department_id = e.department_id AND d.organization_id = e.organization_id
      LEFT JOIN public.employees m   ON m.employee_id = e.manager_employee_id AND m.organization_id = e.organization_id
     WHERE e.organization_id = c_org
     ORDER BY lower(e.full_name), e.employee_id
     LIMIT 1000;

    PERFORM pg_catalog.set_config('app.current_organization_id', COALESCE(v_prev, ''), true);
END;
$$;

REVOKE ALL ON FUNCTION public.report_rizz_tech_employees() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.report_rizz_tech_employees() TO ai_call_platform;

COMMENT ON FUNCTION public.report_rizz_tech_employees() IS
    'Platform-only, read-only report of the Rizz Tech (h2h001) employee list. No argument; fixed organization; no password hash or phone.';
