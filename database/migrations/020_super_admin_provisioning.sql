-- ============================================================================
-- Migration: 020_super_admin_provisioning.sql
-- Purpose:   Super Admin can (1) create an organization together with its first Company Admin in ONE atomic step, (2) assign a plan
--            to an organization and renew / end that subscription, without giving the platform role any broad INSERT right.
--            Also adds users.must_change_password for the temporary first password.
-- Depends on: 001-019 (organizations, users + trigger users_enforce_role_rules, roles, subscription_plans, organization_subscriptions,
--            ai_call_platform and its least-privilege grants from 019). PostgreSQL 18.
-- Rollback:  database/rollback/rollback_020_super_admin_provisioning.sql
--
-- Design (docs: the platform role keeps its D9 grants UNCHANGED - it still cannot INSERT into organizations, users or
-- organization_subscriptions, and still cannot read users.password_hash):
--   * three SECURITY DEFINER functions, owned by the migration owner (the table owner), fixed search_path, EXECUTE granted ONLY to
--     ai_call_platform (revoked from PUBLIC), each refusing any caller whose LOGIN is not the dedicated platform identity;
--   * the tables use FORCE ROW LEVEL SECURITY, which binds the owner too: inside each function the tenant context
--     (app.current_organization_id) is set, transaction-locally, to the ONE organization being handled and cleared before returning;
--   * every input is validated here as well as in the application (defence in depth); errors use fixed SQLSTATE codes the
--     application maps: 22023 invalid input, 23505 duplicate, P0002 not found, 23514 transition not allowed, 42501 wrong caller;
--   * the temporary password never reaches the database: only its Argon2id hash is passed, and the new Company Admin is created with
--     must_change_password = TRUE;
--   * audit rows are NOT written here: the application inserts them in the same transaction (platform audit path unchanged).
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>   (as the migration owner, never as a superuser)
-- ============================================================================

ALTER TABLE public.users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN public.users.must_change_password IS 'TRUE while the account still uses a temporary password: the tenant API allows only the password change.';

-- Organization codes are what a company administrator types at sign-in: they must be unique regardless of letter case (the existing UNIQUE
-- constraint is case-sensitive). If two existing codes differ only in case, this statement fails and the whole migration rolls back untouched.
CREATE UNIQUE INDEX uq_organizations_code_lower ON public.organizations (lower(organization_code));

-- ---------------------------------------------------------------------------------------------------------------------------------
-- The caller must be the dedicated platform login (the same rules as public.app_is_platform_identity(), evaluated on session_user because
-- current_user is the function owner inside a SECURITY DEFINER function).
-- ---------------------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.platform_provisioning_caller_ok()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM pg_catalog.pg_roles r
         WHERE r.rolname = session_user
           AND r.rolcanlogin AND NOT r.rolsuper AND r.rolbypassrls
           AND pg_catalog.pg_has_role(r.oid, 'ai_call_platform', 'USAGE')
           AND NOT pg_catalog.pg_has_role(r.oid, 'ai_call_app', 'MEMBER')
    );
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 1. organization + first Company Admin, atomically
-- ---------------------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.platform_create_organization(
    p_company_name         text,
    p_organization_code    text,
    p_contact_person       text,
    p_admin_name           text,
    p_admin_email          text,
    p_admin_password_hash  text
)
RETURNS TABLE (out_organization_id text, out_admin_user_id bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_name    text := btrim(p_company_name);
    v_code    text := btrim(p_organization_code);
    v_contact text := nullif(btrim(coalesce(p_contact_person, '')), '');
    v_admin   text := btrim(p_admin_name);
    v_email   text := lower(btrim(p_admin_email));
    v_org     text;
    v_role    bigint;
    v_user    bigint;
BEGIN
    IF NOT public.platform_provisioning_caller_ok() THEN
        RAISE EXCEPTION 'Only the platform login may create organizations' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 150 OR v_name ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'invalid company name' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_code IS NULL OR v_code !~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,49}$' THEN
        RAISE EXCEPTION 'invalid organization code' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_contact IS NOT NULL AND (length(v_contact) > 150 OR v_contact ~ '[[:cntrl:]]') THEN
        RAISE EXCEPTION 'invalid contact person' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_admin IS NULL OR length(v_admin) NOT BETWEEN 1 AND 150 OR v_admin ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'invalid administrator name' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_email IS NULL OR length(v_email) > 255 OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
        RAISE EXCEPTION 'invalid administrator email' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_admin_password_hash IS NULL OR p_admin_password_hash !~ '^\$argon2id\$' OR length(p_admin_password_hash) > 255 THEN
        RAISE EXCEPTION 'the password must be supplied as an Argon2id hash' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- A duplicate organization code (in any letter case) is refused by the unique index uq_organizations_code_lower below: a SELECT here could not
    -- see other organizations (forced row-level security binds this function's owner), and the index is also safe against concurrent creations.

    SELECT r.role_id INTO v_role FROM public.roles r WHERE r.role_code = 'COMPANY_ADMIN';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'role COMPANY_ADMIN is missing' USING ERRCODE = 'no_data_found';
    END IF;

    v_org := 'org_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 24);
    PERFORM pg_catalog.set_config('app.current_organization_id', v_org, true);

    INSERT INTO public.organizations (organization_id, company_name, organization_code, contact_person, status)
    VALUES (v_org, v_name, v_code, v_contact, 'active');

    INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status, must_change_password)
    VALUES (v_org, v_role, v_admin, v_email, p_admin_password_hash, 'active', TRUE)
    RETURNING user_id INTO v_user;

    PERFORM pg_catalog.set_config('app.current_organization_id', '', true);
    RETURN QUERY SELECT v_org, v_user;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 2. assign a plan: a new CURRENT subscription whose limits are a snapshot of the plan (the schema's own design)
-- ---------------------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.platform_assign_subscription(
    p_organization_id  text,
    p_plan_id          bigint,
    p_start_date       date,
    p_end_date         date,
    p_status           text
)
RETURNS TABLE (out_subscription_id bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_plan public.subscription_plans%ROWTYPE;
    v_id   bigint;
BEGIN
    IF NOT public.platform_provisioning_caller_ok() THEN
        RAISE EXCEPTION 'Only the platform login may assign subscriptions' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_organization_id IS NULL OR length(p_organization_id) NOT BETWEEN 1 AND 50 OR p_plan_id IS NULL OR p_start_date IS NULL
       OR p_status IS NULL OR p_status NOT IN ('trial', 'active') OR (p_end_date IS NOT NULL AND p_end_date < p_start_date) THEN
        RAISE EXCEPTION 'invalid subscription request' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('subscription:' || p_organization_id, 0));
    PERFORM pg_catalog.set_config('app.current_organization_id', p_organization_id, true);

    IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.organization_id = p_organization_id) THEN
        RAISE EXCEPTION 'organization not found' USING ERRCODE = 'no_data_found';
    END IF;
    SELECT p.* INTO v_plan FROM public.subscription_plans p WHERE p.plan_id = p_plan_id AND p.status = 'active';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'plan not found or retired' USING ERRCODE = 'no_data_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.organization_subscriptions s
                WHERE s.organization_id = p_organization_id AND s.status IN ('trial', 'active', 'suspended')) THEN
        RAISE EXCEPTION 'the organization already has a current subscription' USING ERRCODE = 'unique_violation';
    END IF;

    INSERT INTO public.organization_subscriptions
        (organization_id, plan_id, status, start_date, end_date,
         max_employees, monthly_audio_minutes, storage_limit_bytes, monthly_ai_analyses, monthly_reports, retention_days)
    VALUES
        (p_organization_id, v_plan.plan_id, p_status, p_start_date, p_end_date,
         v_plan.max_employees, v_plan.monthly_audio_minutes, v_plan.storage_limit_bytes, v_plan.monthly_ai_analyses, v_plan.monthly_reports, v_plan.retention_days)
    RETURNING subscription_id INTO v_id;

    PERFORM pg_catalog.set_config('app.current_organization_id', '', true);
    RETURN QUERY SELECT v_id;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 3. renew (end / renewal date) and status transitions of the CURRENT subscription
--    allowed: trial -> active, trial|active -> suspended, suspended -> active, any current -> cancelled | expired.
--    cancelled and expired are final (a new subscription is assigned instead).
-- ---------------------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.platform_update_subscription(
    p_organization_id  text,
    p_set_end_date     boolean,
    p_end_date         date,
    p_set_renewal      boolean,
    p_renewal_date     date,
    p_new_status       text
)
RETURNS TABLE (out_subscription_id bigint, out_status text, out_start_date date, out_end_date date, out_renewal_date date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_cur       public.organization_subscriptions%ROWTYPE;
    v_status    text;
    v_end       date;
    v_renewal   date;
BEGIN
    IF NOT public.platform_provisioning_caller_ok() THEN
        RAISE EXCEPTION 'Only the platform login may change subscriptions' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_organization_id IS NULL OR length(p_organization_id) NOT BETWEEN 1 AND 50
       OR p_set_end_date IS NULL OR p_set_renewal IS NULL
       OR (p_new_status IS NOT NULL AND p_new_status NOT IN ('active', 'suspended', 'cancelled', 'expired'))
       OR (NOT p_set_end_date AND NOT p_set_renewal AND p_new_status IS NULL) THEN
        RAISE EXCEPTION 'invalid subscription change' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('subscription:' || p_organization_id, 0));
    PERFORM pg_catalog.set_config('app.current_organization_id', p_organization_id, true);

    SELECT s.* INTO v_cur FROM public.organization_subscriptions s
     WHERE s.organization_id = p_organization_id AND s.status IN ('trial', 'active', 'suspended') FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'no current subscription' USING ERRCODE = 'no_data_found';
    END IF;

    v_status := v_cur.status;
    IF p_new_status IS NOT NULL AND p_new_status <> v_cur.status THEN
        IF NOT ((v_cur.status = 'trial' AND p_new_status IN ('active', 'suspended', 'cancelled', 'expired'))
             OR (v_cur.status = 'active' AND p_new_status IN ('suspended', 'cancelled', 'expired'))
             OR (v_cur.status = 'suspended' AND p_new_status IN ('active', 'cancelled', 'expired'))) THEN
            RAISE EXCEPTION 'status transition not allowed' USING ERRCODE = 'check_violation';
        END IF;
        v_status := p_new_status;
    END IF;
    v_end := CASE WHEN p_set_end_date THEN p_end_date ELSE v_cur.end_date END;
    v_renewal := CASE WHEN p_set_renewal THEN p_renewal_date ELSE v_cur.renewal_date END;
    IF (v_end IS NOT NULL AND v_end < v_cur.start_date) OR (v_renewal IS NOT NULL AND v_renewal < v_cur.start_date) THEN
        RAISE EXCEPTION 'a date is before the start date' USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.organization_subscriptions
       SET status = v_status, end_date = v_end, renewal_date = v_renewal, updated_at = CURRENT_TIMESTAMP
     WHERE subscription_id = v_cur.subscription_id;

    PERFORM pg_catalog.set_config('app.current_organization_id', '', true);
    RETURN QUERY SELECT v_cur.subscription_id, v_status, v_cur.start_date, v_end, v_renewal;
END;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Privileges: only the platform group may call the three functions (and the caller check above refuses any other login).
-- ---------------------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.platform_provisioning_caller_ok() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.platform_create_organization(text, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.platform_assign_subscription(text, bigint, date, date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.platform_update_subscription(text, boolean, date, boolean, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.platform_provisioning_caller_ok() TO ai_call_platform;
GRANT EXECUTE ON FUNCTION public.platform_create_organization(text, text, text, text, text, text) TO ai_call_platform;
GRANT EXECUTE ON FUNCTION public.platform_assign_subscription(text, bigint, date, date, text) TO ai_call_platform;
GRANT EXECUTE ON FUNCTION public.platform_update_subscription(text, boolean, date, boolean, date, text) TO ai_call_platform;
