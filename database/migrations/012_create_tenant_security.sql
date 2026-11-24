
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

ALTER TABLE call_categories            ENABLE ROW LEVEL SECURITY;
ALTER TABLE call_categories            FORCE  ROW LEVEL SECURITY;

ALTER TABLE product_services           ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_services           FORCE  ROW LEVEL SECURITY;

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

-- ---------- call_categories (organization-managed lookup, decision 4) ----------
CREATE POLICY call_categories_tenant_guard ON call_categories
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY call_categories_tenant_access ON call_categories
    AS PERMISSIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

-- ---------- product_services (organization-managed lookup, decision 4) ----------
CREATE POLICY product_services_tenant_guard ON product_services
    AS RESTRICTIVE FOR ALL
    USING      (organization_id = app_current_organization_id())
    WITH CHECK (organization_id = app_current_organization_id());

CREATE POLICY product_services_tenant_access ON product_services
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
--
--    PostgreSQL roles are cluster-wide, not database-specific.
--    Create the group roles only when they do not already exist.
--    Existing roles must remain NOLOGIN, non-superuser and non-BYPASSRLS.
-- ============================================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_roles
        WHERE rolname = 'ai_call_app'
    ) THEN
        CREATE ROLE ai_call_app NOLOGIN;
    ELSE
        IF EXISTS (
            SELECT 1 FROM pg_catalog.pg_roles
            WHERE rolname = 'ai_call_app'
              AND (rolcanlogin OR rolsuper OR rolbypassrls)
        ) THEN
            RAISE EXCEPTION
                'Existing role ai_call_app has unsafe attributes. Review it manually.';
        END IF;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_roles
        WHERE rolname = 'ai_call_platform'
    ) THEN
        CREATE ROLE ai_call_platform NOLOGIN;
    ELSE
        IF EXISTS (
            SELECT 1 FROM pg_catalog.pg_roles
            WHERE rolname = 'ai_call_platform'
              AND (rolcanlogin OR rolsuper OR rolbypassrls)
        ) THEN
            RAISE EXCEPTION
                'Existing role ai_call_platform has unsafe attributes. Review it manually.';
        END IF;
    END IF;
END;
$$;

GRANT USAGE ON SCHEMA public TO ai_call_app, ai_call_platform;


-- ---------- ai_call_app (tenant traffic, always under RLS) ----------

-- Global reference data: read-only.
GRANT SELECT ON roles, permissions, role_permissions, subscription_plans
    TO ai_call_app;

-- Own organization row: read; Company Admin may edit profile fields only.
-- Status changes are platform-only.
GRANT SELECT ON organizations TO ai_call_app;
GRANT UPDATE (company_name, contact_person, phone, email, updated_at)
    ON organizations TO ai_call_app;

-- Tenant business tables.
GRANT SELECT, INSERT, UPDATE
    ON users, departments, employees, call_categories, product_services,
       call_recordings, recording_metadata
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


-- ---------- ai_call_platform (Super Admin + system jobs) ----------

GRANT SELECT, INSERT, UPDATE
    ON organizations, roles, permissions, subscription_plans,
       organization_subscriptions, users, departments, employees,
       call_categories, product_services,
       call_recordings, recording_metadata, notifications
    TO ai_call_platform;

GRANT SELECT, INSERT, DELETE ON role_permissions TO ai_call_platform;

-- Append-only logs.
GRANT SELECT, INSERT ON audit_logs, usage_logs TO ai_call_platform;


-- ---------- Sequence permissions ----------

-- USAGE permits nextval() and currval() for sequence-generated IDs.
-- Do not grant UPDATE: application roles must not call setval().
-- Do not grant sequence access for tables where the role cannot INSERT.

-- Tenant application: sequences for its INSERT-authorized tables.
GRANT USAGE ON SEQUENCE
    audit_logs_audit_log_id_seq,
    call_categories_category_id_seq,
    call_recordings_recording_id_seq,
    departments_department_id_seq,
    employees_employee_id_seq,
    notifications_notification_id_seq,
    product_services_product_service_id_seq,
    usage_logs_usage_log_id_seq,
    users_user_id_seq
TO ai_call_app;

-- Platform: sequences for its INSERT-authorized tables.
GRANT USAGE ON SEQUENCE
    audit_logs_audit_log_id_seq,
    call_categories_category_id_seq,
    call_recordings_recording_id_seq,
    departments_department_id_seq,
    employees_employee_id_seq,
    notifications_notification_id_seq,
    organization_subscriptions_subscription_id_seq,
    permissions_permission_id_seq,
    product_services_product_service_id_seq,
    roles_role_id_seq,
    subscription_plans_plan_id_seq,
    usage_logs_usage_log_id_seq,
    users_user_id_seq
TO ai_call_platform;



-- ============================================================================
-- 6. users: SUPER_ADMIN protection and platform-account rules
--    (approved decisions 8 and 9; audit issues C3 and C4)
--
--    Enforced on EVERY INSERT and UPDATE of users, for every database role:
--
--    Decision 9 (platform-account organization rule):
--      * role SUPER_ADMIN      -> organization_id MUST be NULL.
--      * any other role        -> organization_id MUST NOT be NULL.
--
--    Decision 8 (no tenant escalation to SUPER_ADMIN):
--      * Creating a SUPER_ADMIN account, assigning the SUPER_ADMIN role, or
--        changing an existing SUPER_ADMIN account is allowed ONLY when the
--        current database role is a superuser or a member of ai_call_platform.
--      * ai_call_app (tenant traffic) is therefore always refused, even if the
--        backend or frontend validation is bypassed.
--
--    Implementation notes:
--      * A CHECK constraint cannot look up the roles table, so a trigger is used.
--      * SECURITY INVOKER (default): current_user is the real caller, which is
--        what the privilege check needs. Both ai_call_app and ai_call_platform
--        already have SELECT on roles.
--      * The trigger never writes to users, so it cannot recurse.
--      * Depends on the seeded role code being exactly 'SUPER_ADMIN'.
--      * Applies to future writes only. Rows that existed before this
--        migration are NOT re-validated; check them separately before go-live.
-- ============================================================================

CREATE FUNCTION users_enforce_role_rules()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_new_role_code       public.roles.role_code%TYPE;
    v_old_role_code       public.roles.role_code%TYPE;
    v_is_platform_caller  BOOLEAN;
BEGIN
    SELECT r.role_code
      INTO v_new_role_code
      FROM public.roles r
     WHERE r.role_id = NEW.role_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'users.role_id % does not exist in roles', NEW.role_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        SELECT r.role_code
          INTO v_old_role_code
          FROM public.roles r
         WHERE r.role_id = OLD.role_id;
    END IF;

    -- Decision 9: organization rule depends on the role.
    IF v_new_role_code = 'SUPER_ADMIN' AND NEW.organization_id IS NOT NULL THEN
        RAISE EXCEPTION 'A SUPER_ADMIN account must not belong to an organization (organization_id must be NULL)'
            USING ERRCODE = 'check_violation';
    END IF;

    IF v_new_role_code <> 'SUPER_ADMIN' AND NEW.organization_id IS NULL THEN
        RAISE EXCEPTION 'Role % requires an organization (only SUPER_ADMIN may have organization_id NULL)', v_new_role_code
            USING ERRCODE = 'check_violation';
    END IF;

    -- Decision 8: only the platform role may create, assign or change SUPER_ADMIN.
    -- (v_old_role_code is NULL on INSERT, so COALESCE makes that case FALSE.)
    IF v_new_role_code = 'SUPER_ADMIN'
       OR COALESCE(v_old_role_code = 'SUPER_ADMIN', FALSE)
    THEN
        SELECT (r.rolsuper OR pg_has_role(current_user, 'ai_call_platform', 'MEMBER'))
          INTO v_is_platform_caller
          FROM pg_catalog.pg_roles r
         WHERE r.rolname = current_user;

        IF NOT COALESCE(v_is_platform_caller, FALSE) THEN
            RAISE EXCEPTION 'Only the platform role may create, assign or modify SUPER_ADMIN accounts'
                USING ERRCODE = 'insufficient_privilege';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_users_enforce_role_rules
    BEFORE INSERT OR UPDATE ON users
    FOR EACH ROW
    EXECUTE FUNCTION users_enforce_role_rules();
