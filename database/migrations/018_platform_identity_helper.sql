-- ============================================================================
-- Migration: 018_platform_identity_helper.sql                        (design D7)
-- Purpose:   One shared, auditable definition of "who is the caller" for every database-level
--            platform-versus-tenant decision, and the audit-trigger rewrite that uses it.
-- Depends on: 012 (roles ai_call_app / ai_call_platform, app_current_user_id()), 014 (audit_logs_validate_actor).
--             Independent of 015-017 (touches no employee object), so it applies on a database before or after them.
-- PostgreSQL: 18.   Rollback: database/rollback/rollback_018_platform_identity_helper.sql (restores the 014 function).
--
-- Helper rules (both functions: SECURITY INVOKER, fixed search_path, no arguments, decided only from the session's own
-- login identity - nothing a client can supply):
--   app_is_platform_identity() is TRUE only when ALL of these hold for the ORIGINAL login (session_user):
--       * it can log in, is NOT a superuser, and has BYPASSRLS set DIRECTLY on itself (never inherited);
--       * it INHERITS the privileges of ai_call_platform (membership granted WITH INHERIT TRUE);
--       * it is NOT a member of ai_call_app in any way (direct, indirect, inheriting or not);
--       * the current role equals the login role (a role switched by SET ROLE is rejected).
--   app_is_tenant_identity() is TRUE only when, for the ORIGINAL login (session_user):
--       * it can log in, is NOT a superuser, does NOT have BYPASSRLS;
--       * it INHERITS the privileges of ai_call_app and is NOT a member of ai_call_platform in any way;
--       * the current role equals the login role.
--   A superuser is neither: it is rejected by both helpers and, below, by the audit trigger.
--
-- Privileges: PUBLIC EXECUTE is revoked; EXECUTE goes only to ai_call_app and ai_call_platform. The audit trigger
-- function is SECURITY INVOKER, so the caller needs EXECUTE on the helpers (it has it through its group role).
--
-- Audit trigger (rewritten from 014; every 014 rule is preserved except the superuser clause):
--   * a caller that is neither a valid platform nor a valid tenant identity (this includes superusers and the table
--     owner) cannot write audit rows;
--   * organization_id IS NULL and actor_type = 'system' remain platform-only;
--   * actor_type = 'user': user_id must equal app.current_user_id, the user must be visible and active, and
--     a platform identity may only attribute events to an active SUPER_ADMIN, a tenant identity only to a user of
--     the row's organization;
--   * append-only triggers of 008 and every constraint of 008 are untouched.
--
-- MANDATORY ROLE CONFIGURATION for the platform login (design D8; see database/provisioning/D8_platform_login.sql):
--   LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, BYPASSRLS (direct), member of ai_call_platform WITH INHERIT TRUE,
--   NOT a member of ai_call_app, owns no object.
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================

CREATE FUNCTION public.app_is_platform_identity()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
    SELECT COALESCE((
        SELECT r.rolcanlogin
           AND NOT r.rolsuper
           AND r.rolbypassrls
           AND pg_catalog.pg_has_role(r.oid, 'ai_call_platform', 'USAGE')
           AND NOT pg_catalog.pg_has_role(r.oid, 'ai_call_app', 'MEMBER')
           AND session_user = current_user
          FROM pg_catalog.pg_roles r
         WHERE r.rolname = session_user
    ), FALSE);
$$;

CREATE FUNCTION public.app_is_tenant_identity()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
    SELECT COALESCE((
        SELECT r.rolcanlogin
           AND NOT r.rolsuper
           AND NOT r.rolbypassrls
           AND pg_catalog.pg_has_role(r.oid, 'ai_call_app', 'USAGE')
           AND NOT pg_catalog.pg_has_role(r.oid, 'ai_call_platform', 'MEMBER')
           AND session_user = current_user
          FROM pg_catalog.pg_roles r
         WHERE r.rolname = session_user
    ), FALSE);
$$;

REVOKE ALL ON FUNCTION public.app_is_platform_identity() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_is_tenant_identity()   FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_is_platform_identity() TO ai_call_app, ai_call_platform;
GRANT EXECUTE ON FUNCTION public.app_is_tenant_identity()   TO ai_call_app, ai_call_platform;

CREATE OR REPLACE FUNCTION public.audit_logs_validate_actor()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_is_platform   BOOLEAN;
    v_is_tenant     BOOLEAN;
    v_ctx_user_id   BIGINT;      -- read ONLY in the 'user' branch
    v_user_org      public.users.organization_id%TYPE;
    v_user_status   public.users.status%TYPE;
    v_role_code     public.roles.role_code%TYPE;
BEGIN
    -- 1. Caller identity, decided from the ORIGINAL login (see the helpers). A superuser, the table owner
    --    or any other role is neither identity and can never reach the tenant branch below.
    v_is_platform := public.app_is_platform_identity();
    v_is_tenant   := public.app_is_tenant_identity();

    IF NOT v_is_platform AND NOT v_is_tenant THEN
        RAISE EXCEPTION 'Audit records may only be written by the tenant application identity or the platform identity'
            USING ERRCODE = 'insufficient_privilege';
    END IF;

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

-- Ownership, trigger and the REVOKE of 014 are unchanged by CREATE OR REPLACE.
