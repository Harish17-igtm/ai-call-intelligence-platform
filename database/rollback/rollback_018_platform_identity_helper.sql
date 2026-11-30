-- ============================================================================
-- rollback_018_platform_identity_helper.sql
-- Restores audit_logs_validate_actor() to its migration-014 definition (verbatim, extracted from 014) and removes the
-- two identity helpers created by 018. Run only if nothing else depends on the helpers (the D10 platform module and
-- the D9 grants call them). Audit rows already written are untouched (audit_logs is append-only).
-- Note: after this rollback a SUPERUSER is again accepted as a platform identity by the audit trigger (014 behaviour).
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================
CREATE OR REPLACE FUNCTION public.audit_logs_validate_actor()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_is_platform   BOOLEAN;
    v_ctx_user_id   BIGINT;      -- read ONLY in the 'user' branch
    v_user_org      public.users.organization_id%TYPE;
    v_user_status   public.users.status%TYPE;
    v_role_code     public.roles.role_code%TYPE;
BEGIN
    -- 1. Caller identity (current_user = effective role of this statement).
    SELECT r.rolsuper
           OR (    r.rolcanlogin
               AND r.rolbypassrls
               AND pg_catalog.pg_has_role(r.oid, 'ai_call_platform', 'USAGE'))
      INTO v_is_platform
      FROM pg_catalog.pg_roles r
     WHERE r.rolname = current_user;

    v_is_platform := COALESCE(v_is_platform, FALSE);

    -- 2. Platform-level rows: platform identity only.
    IF NEW.organization_id IS NULL AND NOT v_is_platform THEN
        RAISE EXCEPTION 'Only the platform identity may write platform-level audit records'
            USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NEW.actor_type = 'system' THEN
        -- 3. System events: platform identity only.
        IF NOT v_is_platform THEN
            RAISE EXCEPTION 'Only the platform identity may record system audit events'
                USING ERRCODE = 'insufficient_privilege';
        END IF;

    ELSIF NEW.actor_type = 'user' THEN
        -- 4. User-attributed events: actor must be the authenticated user.
        --    Missing/empty context -> NULL -> rejected.
        --    Malformed context     -> cast error -> statement fails (fail closed).
        v_ctx_user_id := public.app_current_user_id();

        IF v_ctx_user_id IS NULL OR NEW.user_id IS DISTINCT FROM v_ctx_user_id THEN
            RAISE EXCEPTION 'audit_logs.user_id must match the authenticated user context'
                USING ERRCODE = 'insufficient_privilege';
        END IF;

        -- Invoker rights: tenant callers see only their own organization's
        -- users (RLS), so another organization's user is NOT FOUND.
        SELECT u.organization_id, u.status, r.role_code
          INTO v_user_org, v_user_status, v_role_code
          FROM public.users u
          JOIN public.roles r
            ON r.role_id = u.role_id
         WHERE u.user_id = NEW.user_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Audit actor % is not visible to the caller', NEW.user_id
                USING ERRCODE = 'insufficient_privilege';
        END IF;

        -- 5. Every new user-attributed event needs an ACTIVE user
        --    (inactive and suspended are rejected).
        IF v_user_status IS DISTINCT FROM 'active' THEN
            RAISE EXCEPTION 'Audit actor % is not active (status %)', NEW.user_id, v_user_status
                USING ERRCODE = 'insufficient_privilege';
        END IF;

        IF v_is_platform THEN
            -- 6a. Platform identity may attribute events ONLY to a SUPER_ADMIN
            --     (platform rows or a Super Admin acting on an organization);
            --     never to an arbitrary tenant user.
            IF v_role_code IS DISTINCT FROM 'SUPER_ADMIN' THEN
                RAISE EXCEPTION 'Platform audit events must be attributed to a SUPER_ADMIN'
                    USING ERRCODE = 'insufficient_privilege';
            END IF;
        ELSE
            -- 6b. Tenant identity: actor must belong to the row's organization.
            IF v_user_org IS NULL OR v_user_org <> NEW.organization_id THEN
                RAISE EXCEPTION 'Audit actor does not belong to organization %', NEW.organization_id
                    USING ERRCODE = 'insufficient_privilege';
            END IF;
        END IF;
    END IF;
    -- Any other actor_type is rejected by chk_audit_logs_actor_type (008).

    RETURN NEW;   -- row is never modified
END;
$$;

DROP FUNCTION public.app_is_tenant_identity();
DROP FUNCTION public.app_is_platform_identity();
