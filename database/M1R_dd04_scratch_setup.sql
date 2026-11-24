-- =============================================================================
-- M1R_dd04_scratch_setup.sql  -  revised M1: DD-04 lookup-owner setup and the
--                                temporary tester grants (scratch only)  (rev. 2)
-- [rev. 2] execution-safety rules added; action=grant_tester now has an explicit
-- precondition (ownership transfer completed) that stops before any grant.
--
-- STATUS: proposed, NOT executed. Run only manually, after explicit owner
-- approval. Every action is ONE transaction; any failed postcondition raises
-- an exception, psql stops (exit code 3) and the transaction is rolled back.
--
-- Run as the existing NON-superuser provisioning account, connected ONLY to
-- ai_call_m1_scratch, with exactly one action:
--   psql -X -v ON_ERROR_STOP=1 -v m1r_action=transfer      -h localhost -p 5432 -U <provisioning_account> -d ai_call_m1_scratch -f database/M1R_dd04_scratch_setup.sql
--   psql -X -v ON_ERROR_STOP=1 -v m1r_action=grant_tester  -h localhost -p 5432 -U <provisioning_account> -d ai_call_m1_scratch -f database/M1R_dd04_scratch_setup.sql
--   psql -X -v ON_ERROR_STOP=1 -v m1r_action=revoke_tester -h localhost -p 5432 -U <provisioning_account> -d ai_call_m1_scratch -f database/M1R_dd04_scratch_setup.sql
-- Do NOT add -1 / --single-transaction.
--
-- [rev. 2] EXECUTION SAFETY (PowerShell; the owner runs every command):
--   * Run each command on its own: paste ONE line, press Enter, answer the
--     password prompt, check the exit code, then paste the next line.
--   * Never paste several independent commands at once when any of them can
--     ask for a password: the prompt would read the next pasted line as the
--     password. (The migration foreach loop is ONE PowerShell statement and
--     may be pasted as a single command.)
--   * Order: transfer -> M1R_catalog_checks.sql -> grant_tester ->
--     M1R_runtime_checks.sql -> revoke_tester -> M1R_catalog_checks.sql (final).
--   * ALWAYS run action=revoke_tester after the runtime checks, even if they
--     failed or were interrupted.
--   * Run the final M1R_catalog_checks.sql only after revoke_tester reported
--     DONE (its at-rest checks F14 and T01 fail while tester permissions exist).
--
-- Why the provisioning account runs this (PostgreSQL 18):
--   * ALTER FUNCTION ... OWNER requires the acting role to hold the current
--     owner's privileges, to be able to SET ROLE to the new owner, and the new
--     owner to have CREATE on the function's schema (alter.c).
--   * Granting membership in a role requires ADMIN OPTION on it (user.c). Only
--     the provisioning account holds ADMIN on the m1s_* roles (it created them).
--     m1s_migrator can NOT grant itself membership in m1s_lookup_owner.
--   * Only the function owner can GRANT/REVOKE EXECUTE on the function.
--
-- action=transfer (after migrations 001-014 were applied by m1s_migrator):
--   grant self SET on m1s_migrator; grant m1s_migrator temporary SET on
--   m1s_lookup_owner; as m1s_migrator: harden search_path to pg_catalog, pg_temp,
--   grant USAGE on public + 13 column SELECTs, grant TEMPORARY CREATE on public,
--   ALTER FUNCTION ... OWNER TO m1s_lookup_owner, revoke CREATE; revoke both
--   temporary memberships; verify; COMMIT.
-- action=grant_tester (immediately before M1R_runtime_checks.sql):
--   m1s_tester gets SET (no INHERIT) on m1s_migrator and a TEMPORARY, scratch-only
--   EXECUTE on the lookup. This differs from production on purpose: production
--   grants EXECUTE only to ai_call_app. m1s_tester NEVER gets m1s_lookup_owner.
--   [rev. 2] Before any grant it stops unless action=transfer has completed:
--   function owned by m1s_lookup_owner, SECURITY DEFINER, search_path exactly
--   pg_catalog, pg_temp, EXECUTE exactly {owner, ai_call_app}, no CREATE on
--   public for the owner, and no existing m1s_tester membership.
-- action=revoke_tester (immediately after the runtime checks - ALWAYS, even if
--   they failed or were interrupted): removes both, verifies the at-rest state.
--
-- No password or secret is used. ai_call_app / ai_call_platform memberships,
-- RLS policies, triggers and migrations 012 / 014 are never changed.
-- =============================================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\pset footer off

\if :{?m1r_action}
\else
\echo 'M1R DD-04: STOPPED - run with -v m1r_action=transfer | grant_tester | revoke_tester'
SELECT 1 / 0 AS m1r_stop;
\endif

SELECT CASE WHEN :'m1r_action' IN ('transfer', 'grant_tester', 'revoke_tester') THEN 'true' ELSE 'false' END AS m1r_action_ok,
       CASE WHEN :'m1r_action' = 'transfer'      THEN 'true' ELSE 'false' END AS m1r_do_transfer,
       CASE WHEN :'m1r_action' = 'grant_tester'  THEN 'true' ELSE 'false' END AS m1r_do_grant,
       CASE WHEN :'m1r_action' = 'revoke_tester' THEN 'true' ELSE 'false' END AS m1r_do_revoke
\gset

\if :m1r_action_ok
\else
\echo 'M1R DD-04: STOPPED - unknown m1r_action:' :m1r_action
SELECT 1 / 0 AS m1r_stop;
\endif

-- -----------------------------------------------------------------------------
-- Common guards
-- -----------------------------------------------------------------------------
DO $guard$
DECLARE
    v_me pg_catalog.pg_roles%ROWTYPE;
BEGIN
    IF pg_catalog.current_database() <> 'ai_call_m1_scratch' THEN
        RAISE EXCEPTION 'M1R DD-04: BLOCKED - connect to ai_call_m1_scratch only (connected to %)', pg_catalog.current_database();
    END IF;
    IF session_user <> current_user THEN
        RAISE EXCEPTION 'M1R DD-04: BLOCKED - do not run under SET ROLE';
    END IF;
    SELECT * INTO v_me FROM pg_catalog.pg_roles WHERE rolname = session_user;
    IF NOT FOUND OR v_me.rolsuper THEN
        RAISE EXCEPTION 'M1R DD-04: BLOCKED - superuser sessions are prohibited; do not use postgres or any superuser as a workaround';
    END IF;
    IF NOT v_me.rolcreaterole THEN
        RAISE EXCEPTION 'M1R DD-04: BLOCKED - run as the provisioning account (CREATEROLE required)';
    END IF;
    IF pg_catalog.to_regrole('m1s_migrator') IS NULL OR pg_catalog.to_regrole('m1s_lookup_owner') IS NULL
       OR pg_catalog.to_regrole('m1s_tester') IS NULL OR pg_catalog.to_regrole('ai_call_app') IS NULL
       OR pg_catalog.to_regrole('ai_call_platform') IS NULL THEN
        RAISE EXCEPTION 'M1R DD-04: BLOCKED - a required role is missing';
    END IF;
    IF NOT pg_catalog.pg_has_role(session_user, 'm1s_migrator', 'MEMBER WITH ADMIN OPTION')
       OR NOT pg_catalog.pg_has_role(session_user, 'm1s_lookup_owner', 'MEMBER WITH ADMIN OPTION')
       OR NOT pg_catalog.pg_has_role(session_user, 'm1s_tester', 'MEMBER WITH ADMIN OPTION') THEN
        RAISE EXCEPTION 'M1R DD-04: BLOCKED - the provisioning account lacks ADMIN OPTION on the m1s_* roles';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles
                   WHERE rolname = 'm1s_lookup_owner' AND NOT rolcanlogin AND NOT rolinherit AND rolbypassrls
                     AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication)) THEN
        RAISE EXCEPTION 'M1R DD-04: BLOCKED - m1s_lookup_owner attributes are not NOLOGIN NOINHERIT BYPASSRLS only';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am
               WHERE am.roleid = pg_catalog.to_regrole('m1s_lookup_owner') AND (am.set_option OR am.inherit_option))
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am WHERE am.member = pg_catalog.to_regrole('m1s_lookup_owner')) THEN
        RAISE EXCEPTION 'M1R DD-04: BLOCKED - m1s_lookup_owner has a SET/INHERIT member or a membership (expected none at rest)';
    END IF;
    IF pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)') IS NULL THEN
        RAISE EXCEPTION 'M1R DD-04: BLOCKED - public.auth_find_login_accounts(text, text) not found (migrations not applied?)';
    END IF;
END
$guard$;

-- =============================================================================
-- action = transfer
-- =============================================================================
\if :m1r_do_transfer

DO $pre_transfer$
BEGIN
    IF (SELECT pg_catalog.pg_get_userbyid(p.proowner) FROM pg_catalog.pg_proc p
        WHERE p.oid = pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)')) <> 'm1s_migrator' THEN
        RAISE EXCEPTION 'M1R DD-04 transfer: BLOCKED - the function is not owned by m1s_migrator (already transferred, or migrations applied by another role)';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am
               WHERE am.roleid = pg_catalog.to_regrole('m1s_migrator')
                 AND am.member <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = session_user)) THEN
        RAISE EXCEPTION 'M1R DD-04 transfer: BLOCKED - m1s_migrator has unexpected members';
    END IF;
END
$pre_transfer$;

BEGIN;
-- Temporary memberships (granted by the provisioning account, which holds ADMIN).
GRANT m1s_migrator     TO SESSION_USER WITH INHERIT FALSE, SET TRUE;
GRANT m1s_lookup_owner TO m1s_migrator WITH INHERIT FALSE, SET TRUE;

SET LOCAL ROLE m1s_migrator;   -- current function owner and database owner

-- Function hardening while m1s_migrator still owns it (afterwards only the
-- NOLOGIN owner could change it). Every table in the body is schema-qualified.
ALTER FUNCTION public.auth_find_login_accounts(text, text) SET search_path = pg_catalog, pg_temp;

-- Minimum privileges of the lookup owner: schema USAGE + 13 column SELECTs.
GRANT USAGE ON SCHEMA public TO m1s_lookup_owner;
GRANT SELECT (user_id, organization_id, status, password_hash, email, role_id) ON public.users TO m1s_lookup_owner;
GRANT SELECT (role_id, role_code) ON public.roles TO m1s_lookup_owner;
GRANT SELECT (organization_id, status, organization_code) ON public.organizations TO m1s_lookup_owner;
GRANT SELECT (user_id, employee_code) ON public.employees TO m1s_lookup_owner;

-- TEMPORARY CREATE: required by ALTER ... OWNER (new owner needs CREATE on the
-- schema). It must not outlive this transaction: a lookup owner with CREATE on
-- public could plant exact-type overloads (e.g. lower(varchar)) that would be
-- resolved ahead of pg_catalog in any function still searching public.
GRANT CREATE ON SCHEMA public TO m1s_lookup_owner;
ALTER FUNCTION public.auth_find_login_accounts(text, text) OWNER TO m1s_lookup_owner;
REVOKE CREATE ON SCHEMA public FROM m1s_lookup_owner;

RESET ROLE;
REVOKE m1s_lookup_owner FROM m1s_migrator;
REVOKE m1s_migrator     FROM SESSION_USER;

DO $post_transfer$
DECLARE
    v_fn   oid := pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)');
    v_lo   oid := pg_catalog.to_regrole('m1s_lookup_owner');
    v_mig  oid := pg_catalog.to_regrole('m1s_migrator');
    v_app  oid := pg_catalog.to_regrole('ai_call_app');
    v_plat oid := pg_catalog.to_regrole('ai_call_platform');
    v_me   oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = session_user);
    v_fail text[] := ARRAY[]::text[];
BEGIN
    IF (SELECT proowner FROM pg_catalog.pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_lo THEN
        v_fail := pg_catalog.array_append(v_fail, 'owner is not m1s_lookup_owner');
    END IF;
    IF NOT COALESCE((SELECT p.prosecdef
                            AND pg_catalog.cardinality(p.proconfig) = 1
                            AND pg_catalog.translate(p.proconfig[1], ' "', '') = 'search_path=pg_catalog,pg_temp'
                     FROM pg_catalog.pg_proc p WHERE p.oid = v_fn), FALSE) THEN
        v_fail := pg_catalog.array_append(v_fail, 'not SECURITY DEFINER with search_path = pg_catalog, pg_temp');
    END IF;
    IF (SELECT count(*) FROM pg_catalog.pg_proc p, LATERAL pg_catalog.aclexplode(p.proacl) a WHERE p.oid = v_fn) <> 2
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p, LATERAL pg_catalog.aclexplode(p.proacl) a
                  WHERE p.oid = v_fn
                    AND (a.grantee NOT IN (v_lo, v_app) OR a.privilege_type <> 'EXECUTE'
                         OR (a.grantee = v_app AND a.is_grantable)))
       OR NOT pg_catalog.has_function_privilege(v_app, v_fn, 'EXECUTE')
       OR pg_catalog.has_function_privilege(v_plat, v_fn, 'EXECUTE') THEN
        v_fail := pg_catalog.array_append(v_fail, 'EXECUTE is not exactly {owner, ai_call_app}');
    END IF;
    IF pg_catalog.has_schema_privilege(v_lo, 'public', 'CREATE') THEN
        v_fail := pg_catalog.array_append(v_fail, 'temporary CREATE on public was not revoked');
    END IF;
    IF NOT pg_catalog.has_schema_privilege(v_lo, 'public', 'USAGE') THEN
        v_fail := pg_catalog.array_append(v_fail, 'lookup owner lacks USAGE on public');
    END IF;
    IF EXISTS (SELECT 1 FROM (VALUES ('users', 'user_id'), ('users', 'organization_id'), ('users', 'status'),
                                     ('users', 'password_hash'), ('users', 'email'), ('users', 'role_id'),
                                     ('roles', 'role_id'), ('roles', 'role_code'),
                                     ('organizations', 'organization_id'), ('organizations', 'status'),
                                     ('organizations', 'organization_code'),
                                     ('employees', 'user_id'), ('employees', 'employee_code')) AS n(t, c)
               WHERE NOT pg_catalog.has_column_privilege(v_lo, ('public.' || n.t)::pg_catalog.regclass, n.c, 'SELECT')) THEN
        v_fail := pg_catalog.array_append(v_fail, 'a required column SELECT is missing');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am WHERE am.roleid = v_lo AND (am.set_option OR am.inherit_option))
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am WHERE am.member = v_lo) THEN
        v_fail := pg_catalog.array_append(v_fail, 'm1s_lookup_owner has a SET/INHERIT member or a membership');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am WHERE am.roleid = v_lo AND am.member = v_mig) THEN
        v_fail := pg_catalog.array_append(v_fail, 'm1s_migrator is still a member of m1s_lookup_owner');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am
               WHERE am.roleid = v_mig AND am.member = v_me AND (am.set_option OR am.inherit_option)) THEN
        v_fail := pg_catalog.array_append(v_fail, 'provisioning account kept SET/INHERIT on m1s_migrator');
    END IF;
    IF pg_catalog.cardinality(v_fail) > 0 THEN
        RAISE EXCEPTION 'M1R DD-04 transfer: postconditions failed (rolled back): %', pg_catalog.array_to_string(v_fail, '; ');
    END IF;
END
$post_transfer$;

COMMIT;
\echo 'M1R DD-04 RESULT: transfer DONE - owner m1s_lookup_owner, search_path pg_catalog, pg_temp, temporary CREATE and memberships removed.'
\endif

-- =============================================================================
-- action = grant_tester  (scratch-only, temporary; differs from production)
-- =============================================================================
\if :m1r_do_grant

-- [rev. 2] Precondition: the DD-04 transfer must be complete. Runs BEFORE the
-- transaction; any failure raises, psql stops, and nothing is granted.
DO $pre_grant$
DECLARE
    v_fn   oid := pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)');
    v_lo   oid := pg_catalog.to_regrole('m1s_lookup_owner');
    v_app  oid := pg_catalog.to_regrole('ai_call_app');
    v_t    oid := pg_catalog.to_regrole('m1s_tester');
    v_fail text[] := ARRAY[]::text[];
BEGIN
    IF (SELECT p.proowner FROM pg_catalog.pg_proc p WHERE p.oid = v_fn) IS DISTINCT FROM v_lo THEN
        v_fail := pg_catalog.array_append(v_fail, 'the function is not owned by m1s_lookup_owner (run action=transfer first)');
    END IF;
    IF NOT COALESCE((SELECT p.prosecdef
                            AND pg_catalog.cardinality(p.proconfig) = 1
                            AND pg_catalog.translate(p.proconfig[1], ' "', '') = 'search_path=pg_catalog,pg_temp'
                     FROM pg_catalog.pg_proc p WHERE p.oid = v_fn), FALSE) THEN
        v_fail := pg_catalog.array_append(v_fail, 'hardened configuration missing (SECURITY DEFINER with search_path = pg_catalog, pg_temp)');
    END IF;
    IF (SELECT count(*) FROM pg_catalog.pg_proc p, LATERAL pg_catalog.aclexplode(p.proacl) a WHERE p.oid = v_fn) <> 2
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p, LATERAL pg_catalog.aclexplode(p.proacl) a
                  WHERE p.oid = v_fn AND (a.grantee NOT IN (v_lo, v_app) OR a.privilege_type <> 'EXECUTE'))
       OR NOT pg_catalog.has_function_privilege(v_app, v_fn, 'EXECUTE') THEN
        v_fail := pg_catalog.array_append(v_fail, 'EXECUTE is not at rest {owner, ai_call_app} (already granted? run action=revoke_tester first)');
    END IF;
    IF pg_catalog.has_schema_privilege(v_lo, 'public', 'CREATE') THEN
        v_fail := pg_catalog.array_append(v_fail, 'm1s_lookup_owner still has CREATE on public (transfer incomplete)');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am WHERE am.member = v_t) THEN
        v_fail := pg_catalog.array_append(v_fail, 'm1s_tester already has a membership (run action=revoke_tester first)');
    END IF;
    IF pg_catalog.cardinality(v_fail) > 0 THEN
        RAISE EXCEPTION 'M1R DD-04 grant_tester: BLOCKED before any grant: %', pg_catalog.array_to_string(v_fail, '; ');
    END IF;
END
$pre_grant$;

BEGIN;
GRANT m1s_migrator TO m1s_tester WITH INHERIT FALSE, SET TRUE;

-- Act as the function owner only to issue the EXECUTE grant; removed below.
GRANT m1s_lookup_owner TO SESSION_USER WITH INHERIT FALSE, SET TRUE;
SET LOCAL ROLE m1s_lookup_owner;
GRANT EXECUTE ON FUNCTION public.auth_find_login_accounts(text, text) TO m1s_tester;
RESET ROLE;
REVOKE m1s_lookup_owner FROM SESSION_USER;

DO $post_grant$
DECLARE
    v_fn  oid := pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)');
    v_lo  oid := pg_catalog.to_regrole('m1s_lookup_owner');
    v_app oid := pg_catalog.to_regrole('ai_call_app');
    v_t   oid := pg_catalog.to_regrole('m1s_tester');
    v_fail text[] := ARRAY[]::text[];
BEGIN
    IF NOT pg_catalog.pg_has_role(v_t, 'm1s_migrator', 'SET') OR pg_catalog.pg_has_role(v_t, 'm1s_migrator', 'USAGE') THEN
        v_fail := pg_catalog.array_append(v_fail, 'm1s_tester must have SET but no INHERIT on m1s_migrator');
    END IF;
    IF pg_catalog.pg_has_role(v_t, v_lo, 'MEMBER') THEN
        v_fail := pg_catalog.array_append(v_fail, 'm1s_tester can reach m1s_lookup_owner');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am
               WHERE am.member = v_t AND am.roleid <> pg_catalog.to_regrole('m1s_migrator')) THEN
        v_fail := pg_catalog.array_append(v_fail, 'm1s_tester has an unexpected membership');
    END IF;
    IF (SELECT count(*) FROM pg_catalog.pg_proc p, LATERAL pg_catalog.aclexplode(p.proacl) a WHERE p.oid = v_fn) <> 3
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p, LATERAL pg_catalog.aclexplode(p.proacl) a
                  WHERE p.oid = v_fn
                    AND (a.grantee NOT IN (v_lo, v_app, v_t) OR a.privilege_type <> 'EXECUTE'
                         OR (a.grantee <> v_lo AND a.is_grantable))) THEN
        v_fail := pg_catalog.array_append(v_fail, 'EXECUTE is not exactly {owner, ai_call_app, m1s_tester (temporary)}');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am WHERE am.roleid = v_lo AND (am.set_option OR am.inherit_option)) THEN
        v_fail := pg_catalog.array_append(v_fail, 'a role kept SET/INHERIT on m1s_lookup_owner');
    END IF;
    IF pg_catalog.cardinality(v_fail) > 0 THEN
        RAISE EXCEPTION 'M1R DD-04 grant_tester: postconditions failed (rolled back): %', pg_catalog.array_to_string(v_fail, '; ');
    END IF;
END
$post_grant$;

COMMIT;
\echo 'M1R DD-04 RESULT: grant_tester DONE - TEMPORARY scratch-only EXECUTE and SET on m1s_migrator for m1s_tester. ALWAYS run action=revoke_tester after the runtime checks, even if they fail.'
\endif

-- =============================================================================
-- action = revoke_tester  (restores the at-rest permission model)
-- =============================================================================
\if :m1r_do_revoke

BEGIN;
GRANT m1s_lookup_owner TO SESSION_USER WITH INHERIT FALSE, SET TRUE;
SET LOCAL ROLE m1s_lookup_owner;
REVOKE EXECUTE ON FUNCTION public.auth_find_login_accounts(text, text) FROM m1s_tester;
RESET ROLE;
REVOKE m1s_lookup_owner FROM SESSION_USER;
REVOKE m1s_migrator FROM m1s_tester;

DO $post_revoke$
DECLARE
    v_fn  oid := pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)');
    v_lo  oid := pg_catalog.to_regrole('m1s_lookup_owner');
    v_app oid := pg_catalog.to_regrole('ai_call_app');
    v_t   oid := pg_catalog.to_regrole('m1s_tester');
    v_fail text[] := ARRAY[]::text[];
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am WHERE am.member = v_t) THEN
        v_fail := pg_catalog.array_append(v_fail, 'm1s_tester still has a membership');
    END IF;
    IF pg_catalog.has_function_privilege(v_t, v_fn, 'EXECUTE') THEN
        v_fail := pg_catalog.array_append(v_fail, 'm1s_tester still has EXECUTE');
    END IF;
    IF (SELECT count(*) FROM pg_catalog.pg_proc p, LATERAL pg_catalog.aclexplode(p.proacl) a WHERE p.oid = v_fn) <> 2
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p, LATERAL pg_catalog.aclexplode(p.proacl) a
                  WHERE p.oid = v_fn AND (a.grantee NOT IN (v_lo, v_app) OR a.privilege_type <> 'EXECUTE')) THEN
        v_fail := pg_catalog.array_append(v_fail, 'EXECUTE is not exactly {owner, ai_call_app}');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am WHERE am.roleid = v_lo AND (am.set_option OR am.inherit_option)) THEN
        v_fail := pg_catalog.array_append(v_fail, 'a role kept SET/INHERIT on m1s_lookup_owner');
    END IF;
    IF pg_catalog.cardinality(v_fail) > 0 THEN
        RAISE EXCEPTION 'M1R DD-04 revoke_tester: postconditions failed (rolled back): %', pg_catalog.array_to_string(v_fail, '; ');
    END IF;
END
$post_revoke$;

COMMIT;
\echo 'M1R DD-04 RESULT: revoke_tester DONE - at-rest permissions restored. Re-run M1R_catalog_checks.sql to confirm.'
\endif
