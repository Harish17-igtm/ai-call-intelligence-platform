-- ============================================================================
-- Rollback for: 022_new_company_admin_no_forced_password_change.sql
-- Restores the migration 020 behaviour: a Company Admin created with a new organization gets must_change_password = TRUE.
-- Only the function body changes (owner and ACL are kept by CREATE OR REPLACE). Accounts already created are NOT changed.
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>   (as the migration owner m1s_migrator)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.platform_create_organization(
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
