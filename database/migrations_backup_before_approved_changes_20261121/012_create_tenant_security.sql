-- ============================================================================
-- Migration: 012_create_tenant_security.sql
-- Purpose:   Database-level tenant isolation using PostgreSQL Row-Level
--            Security (RLS), database roles, privileges, and a narrow
--            login-lookup function.
-- Database:  ai_call_intelligence
-- PostgreSQL: 18
--
-- SRS references:
--   §12  "Tenant isolation must be enforced at the backend and database-access
--        levels, not only through frontend visibility."
--   §18  Tenant-level data isolation; role-based access control.
--
-- APPROVED DESIGN (2026-11-21):
--   * RLS on ALL tenant tables, including existing organizations, users and
--     departments.
--   * Super Admin / system jobs use a SEPARATE database role with BYPASSRLS.
--   * Login uses a SECURITY DEFINER lookup function (users table is otherwise
--     invisible until the organization is known).
--
-- ---------------------------------------------------------------------------
-- HOW THE BACKEND MUST USE THIS (tenant context contract)
-- ---------------------------------------------------------------------------
--   Every tenant request runs inside ONE transaction and sets context FIRST,
--   using transaction-local settings (third argument = true):
--
--     BEGIN;
--     SELECT set_config('app.current_organization_id', $1, true),
--            set_config('app.current_user_id',         $2, true);
--     ... queries ...
--     COMMIT;
--
--   * Values come from the verified JWT, never from request body/query.
--   * is_local = true means the values disappear at COMMIT/ROLLBACK, so they
--     cannot leak to the next request that reuses the pooled connection
--     (safe with node-postgres pools and PgBouncer transaction pooling).
--   * NEVER use session-level SET / set_config(..., false).
--   * If context is missing, the helper functions return NULL and every
--     policy evaluates to false -> zero rows (fail closed).
--
-- ---------------------------------------------------------------------------
-- DATABASE ROLES
-- ---------------------------------------------------------------------------
--   This migration creates two NOLOGIN group roles (no passwords here):
--     ai_call_app       tenant traffic. Always restricted by RLS.
--     ai_call_platform  Super Admin endpoints + cross-tenant system jobs
--                       (e.g. retention cleanup).
--   LOGIN roles with passwords are created MANUALLY by a DBA (see
--   database/README.md), because passwords must never be stored in SQL files:
--     CREATE ROLE <app_login>      LOGIN PASSWORD '...' IN ROLE ai_call_app;
--     CREATE ROLE <platform_login> LOGIN BYPASSRLS PASSWORD '...' IN ROLE ai_call_platform;
--   (BYPASSRLS is a role ATTRIBUTE and is NOT inherited through membership,
--    so it must be set on the platform LOGIN role itself.)
--
-- ---------------------------------------------------------------------------
-- WHAT RLS DOES NOT DO (still the backend's job)
-- ---------------------------------------------------------------------------
--   * Role rules INSIDE an organization (employee sees only own recordings,
--     manager sees only own team, who may download audio, etc.).
--   * Preventing a Company Admin from assigning a platform role to a user.
--   * Protecting against code that sets a forged tenant context: the context
--     must only ever come from the verified token.
--
-- PREREQUISITES: run as the database OWNER/superuser that also runs migrations
-- 001-011 (needs CREATEROLE, and the owner must bypass RLS so the login
-- function works — a superuser does).
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================


-- ============================================================================
-- 1. Tenant context helper functions
-- ============================================================================

-- Current organization from the transaction-local setting; NULL if not set.
CREATE FUNCTION app_current_organization_id()
RETURNS TEXT
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
    SELECT NULLIF(current_setting('app.current_organization_id', true), '');
$$;

-- Current user from the transaction-local setting; NULL if not set.
CREATE FUNCTION app_current_user_id()
RETURNS BIGINT
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::BIGINT;
$$;


-- ============================================================================
-- 2. Enable and FORCE RLS on every tenant table
--    FORCE = the table owner is also subject to RLS (superusers and
--    BYPASSRLS roles are still exempt).
-- ============================================================================

ALTER TABLE organizations              ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations              FORCE  ROW LEVEL SECURITY;

ALTER TABLE users                      ENABLE ROW LEVEL SECURITY;
ALTER TABLE users                      FORCE  ROW LEVEL SECURITY;

ALTER TABLE departments                ENABLE ROW LEVEL SECURITY;
ALTER TABLE departments                FORCE  ROW LEVEL SECURITY;

ALTER TABLE employees                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees                  FORCE  ROW LEVEL SECURITY;

ALTER TABLE call_recordings            ENABLE ROW LEVEL SECURITY;
ALTER TABLE call_recordings            FORCE  ROW LEVEL SECURITY;

ALTER TABLE recording_metadata         ENABLE ROW LEVEL SECURITY;
ALTER TABLE recording_metadata         FORCE  ROW LEVEL SECURITY;

ALTER TABLE audit_logs                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs                 FORCE  ROW LEVEL SECURITY;

ALTER TABLE notifications              ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications              FORCE  ROW LEVEL SECURITY;

ALTER TABLE organization_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_subscriptions FORCE  ROW LEVEL SECURITY;

ALTER TABLE usage_logs                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_logs                 FORCE  ROW LEVEL SECURITY;

-- NOT tenant tables (no organization_id; global reference data, read-only
-- for ai_call_app): roles, permissions, role_permissions, subscription_plans.


-- ============================================================================
-- 3. Policies
--
--    Pattern for each tenant table:
--      *_tenant_guard   RESTRICTIVE  -> row MUST be in the current organization.
--                                       Any policy added in the future is
--                                       always AND-ed with this guard, so a
--                                       future mistake cannot open cross-tenant
--                                       access.
--      *_tenant_access  PERMISSIVE   -> grants access (also limited to the
--                                       current organization).
--    With no permissive policy, PostgreSQL denies everything.
--    Policies apply TO PUBLIC; what each role may actually do (SELECT / INSERT
--    / UPDATE) is controlled by GRANTs in section 5.
-- ============================================================================

-- ---------- organizations (a tenant sees only its own organization row) ----------
CREATE POLICY organizations_tenant_guard ON organizations
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY organizations_tenant_access ON organizations
    AS PERMISSIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

-- ---------- users (platform users with NULL organization are never visible) ----------
CREATE POLICY users_tenant_guard ON users
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY users_tenant_access ON users
    AS PERMISSIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

-- ---------- departments ----------
CREATE POLICY departments_tenant_guard ON departments
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY departments_tenant_access ON departments
    AS PERMISSIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

-- ---------- employees ----------
CREATE POLICY employees_tenant_guard ON employees
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY employees_tenant_access ON employees
    AS PERMISSIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

-- ---------- call_recordings ----------
CREATE POLICY call_recordings_tenant_guard ON call_recordings
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY call_recordings_tenant_access ON call_recordings
    AS PERMISSIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

-- ---------- recording_metadata ----------
CREATE POLICY recording_metadata_tenant_guard ON recording_metadata
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY recording_metadata_tenant_access ON recording_metadata
    AS PERMISSIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

-- ---------- audit_logs (platform rows with NULL organization never visible to tenants) ----------
CREATE POLICY audit_logs_tenant_guard ON audit_logs
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY audit_logs_tenant_access ON audit_logs
    AS PERMISSIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

-- ---------- notifications (own organization AND own notifications) ----------
CREATE POLICY notifications_tenant_guard ON notifications
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

-- Read only your own notifications.
CREATE POLICY notifications_select_own ON notifications
    AS PERMISSIVE FOR SELECT
    USING (recipient_user_id = app_current_user_id());

-- Mark only your own notifications as read.
CREATE POLICY notifications_update_own ON notifications
    AS PERMISSIVE FOR UPDATE
    USING      (recipient_user_id = app_current_user_id())
    WITH CHECK (recipient_user_id = app_current_user_id());

-- The system may create a notification for ANY user in the current organization.
-- NOTE: do not use INSERT ... RETURNING when notifying another user; RETURNING
-- requires the SELECT policy, which only allows your own notifications.
CREATE POLICY notifications_insert_same_org ON notifications
    AS PERMISSIVE FOR INSERT
    WITH CHECK (organization_id = app_current_organization_id());

-- No DELETE policy: notifications cannot be deleted by tenant traffic.

-- ---------- organization_subscriptions ----------
CREATE POLICY organization_subscriptions_tenant_guard ON organization_subscriptions
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY organization_subscriptions_tenant_access ON organization_subscriptions
    AS PERMISSIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

-- ---------- usage_logs ----------
CREATE POLICY usage_logs_tenant_guard ON usage_logs
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY usage_logs_tenant_access ON usage_logs
    AS PERMISSIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());


-- ============================================================================
-- 4. Login lookup (SECURITY DEFINER)
--
--    At login the organization is not yet known, so RLS would hide every user.
--    This function returns ONLY what the backend needs to verify a password,
--    for ONE identifier (email or employee code), and nothing else.
--
--    * Runs with the privileges of its owner (the migration owner), which must
--      bypass RLS. If the owner does not bypass RLS it returns no rows
--      (fails closed).
--    * p_organization_code is optional. Emails are unique only PER
--      organization (migration 003), and employee codes are unique only per
--      organization (migration 005), so more than one row can match. The
--      backend must then ask the user for their organization code.
--    * Returns at most 5 rows.
--    * Only ai_call_app may execute it.
-- ============================================================================

CREATE FUNCTION auth_find_login_accounts(
    p_login_identifier TEXT,
    p_organization_code TEXT DEFAULT NULL
)
RETURNS TABLE (
    user_id BIGINT,
    organization_id VARCHAR(50),
    organization_status VARCHAR(20),
    role_code VARCHAR(50),
    user_status VARCHAR(20),
    password_hash VARCHAR(255)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT
        u.user_id,
        u.organization_id,
        o.status        AS organization_status,
        r.role_code,
        u.status        AS user_status,
        u.password_hash
    FROM public.users u
    JOIN public.roles r
        ON r.role_id = u.role_id
    LEFT JOIN public.organizations o
        ON o.organization_id = u.organization_id
    LEFT JOIN public.employees e
        ON e.user_id = u.user_id
    WHERE
        LENGTH(TRIM(COALESCE(p_login_identifier, ''))) > 0
        AND (
            LOWER(u.email) = LOWER(TRIM(p_login_identifier))
            OR LOWER(e.employee_code) = LOWER(TRIM(p_login_identifier))
        )
        AND (
            p_organization_code IS NULL
            OR o.organization_code = TRIM(p_organization_code)
        )
    ORDER BY u.user_id
    LIMIT 5;
$$;

-- Functions are executable by PUBLIC by default; lock this one down.
REVOKE ALL ON FUNCTION auth_find_login_accounts(TEXT, TEXT) FROM PUBLIC;


-- ============================================================================
-- 5. Group roles and privileges (least privilege)
--    No DELETE is granted anywhere: business records are soft-deleted /
--    deactivated. Hard deletion is a reviewed DBA operation.
-- ============================================================================

CREATE ROLE ai_call_app NOLOGIN;
CREATE ROLE ai_call_platform NOLOGIN;

GRANT USAGE ON SCHEMA public TO ai_call_app, ai_call_platform;

-- ---------- ai_call_app (tenant traffic, always under RLS) ----------

-- Global reference data: read-only.
GRANT SELECT ON roles, permissions, role_permissions, subscription_plans
    TO ai_call_app;

-- Own organization row: read; Company Admin may edit profile fields only
-- (SRS §15 "Company details"). Status changes are platform-only.
GRANT SELECT ON organizations TO ai_call_app;
GRANT UPDATE (company_name, contact_person, phone, email, updated_at)
    ON organizations TO ai_call_app;

-- Tenant business tables.
GRANT SELECT, INSERT, UPDATE
    ON users, departments, employees, call_recordings, recording_metadata
    TO ai_call_app;

-- Notifications: create for same-org users; read/mark-read own only (RLS).
GRANT SELECT, INSERT ON notifications TO ai_call_app;
GRANT UPDATE (is_read, read_at) ON notifications TO ai_call_app;

-- Subscription info: read-only for tenants.
GRANT SELECT ON organization_subscriptions TO ai_call_app;

-- Append-only logs.
GRANT SELECT, INSERT ON audit_logs, usage_logs TO ai_call_app;

-- Login lookup.
GRANT EXECUTE ON FUNCTION auth_find_login_accounts(TEXT, TEXT) TO ai_call_app;

-- ---------- ai_call_platform (Super Admin + system jobs; login role has BYPASSRLS) ----------

GRANT SELECT, INSERT, UPDATE
    ON organizations, roles, permissions, subscription_plans,
       organization_subscriptions, users, departments, employees,
       call_recordings, recording_metadata, notifications
    TO ai_call_platform;

GRANT SELECT, INSERT, DELETE ON role_permissions TO ai_call_platform;

-- Append-only logs.
GRANT SELECT, INSERT ON audit_logs, usage_logs TO ai_call_platform;
