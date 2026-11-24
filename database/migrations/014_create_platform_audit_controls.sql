-- ============================================================================
-- Migration: 014_create_platform_audit_controls.sql
-- Purpose:   Validate the actor of EVERY insert into public.audit_logs
--            (approved Option A: platform-level audit records).
-- Target:    Fresh scratch database for initial testing.
--            Production execution requires separate explicit owner approval.
-- PostgreSQL: 18
--
-- Approved rules:
--   * Platform identity = superuser, OR a role that
--       - can LOG IN (rolcanlogin),
--       - has BYPASSRLS set DIRECTLY on itself (rolbypassrls; this attribute is
--         never inherited), and
--       - INHERITS the privileges of ai_call_platform through its membership
--         (pg_has_role(..., 'USAGE')).
--     Group membership alone, a non-inheriting membership, or
--     SET ROLE ai_call_platform is NOT a platform identity.
--   * actor_type = 'system'   -> platform identity only (user_id NULL is
--                                enforced by chk_audit_logs_actor_consistency).
--   * organization_id IS NULL -> platform identity only.
--   * actor_type = 'user'     -> user_id must equal app.current_user_id, the
--                                user must exist and be 'active', and:
--        - platform identity: actor must be an active SUPER_ADMIN
--          (platform rows, or a Super Admin acting on an organization);
--        - tenant identity:   actor must belong to the row's organization.
--   * Existing historical audit rows are never re-validated or changed.
--
-- MANDATORY ROLE CONFIGURATION (for the future platform LOGIN role):
--   Membership in ai_call_platform must be granted WITH INHERIT TRUE, e.g.
--     CREATE ROLE <platform_login> LOGIN BYPASSRLS INHERIT
--         PASSWORD '<secret>' IN ROLE ai_call_platform;
--   (PostgreSQL 16+: inheritance is a property of each membership grant;
--    rolinherit only sets the default for future grants, so it is not checked.)
--
-- Not changed: RLS policies, grants, sequence grants, append-only triggers
-- (migrations 008, 012, 013).
--
-- Dependency: the role code must be seeded exactly as 'SUPER_ADMIN'
-- (documented in database/seeds/README.md; not defined by any migration).
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================

CREATE FUNCTION public.audit_logs_validate_actor()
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

-- Trigger functions cannot be called directly, and PostgreSQL checks EXECUTE
-- on a trigger function only when CREATE TRIGGER runs (the migration owner),
-- not each time the trigger fires. Revoking PUBLIC is therefore safe hardening.
REVOKE ALL ON FUNCTION public.audit_logs_validate_actor() FROM PUBLIC;

CREATE TRIGGER trg_audit_logs_validate_actor
    BEFORE INSERT ON public.audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION public.audit_logs_validate_actor();
