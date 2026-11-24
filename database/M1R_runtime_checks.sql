-- =============================================================================
-- M1R_runtime_checks.sql  -  revised M1 runtime checks without superuser  (rev. 1)
--
-- STATUS: proposed, NOT executed. Run only manually, after explicit owner
-- approval, between
--   M1R_dd04_scratch_setup.sql -v m1r_action=grant_tester   (before)
--   M1R_dd04_scratch_setup.sql -v m1r_action=revoke_tester  (after, ALWAYS)
--
-- Run as m1s_tester, connected ONLY to ai_call_m1_scratch:
--   psql -X -v ON_ERROR_STOP=1 -h localhost -p 5432 -U m1s_tester -d ai_call_m1_scratch -f database/M1R_runtime_checks.sql
-- Do NOT add -1 / --single-transaction.
--
-- Identity model (no superuser, no BYPASSRLS for the tester):
--   * m1s_tester: plain LOGIN; SET (no INHERIT) on m1s_migrator only; a
--     TEMPORARY scratch-only EXECUTE on the lookup (production: only
--     ai_call_app has EXECUTE). It can never SET ROLE to m1s_lookup_owner.
--   * m1s_migrator (via SET LOCAL ROLE): table owner WITHOUT BYPASSRLS. FORCE
--     ROW LEVEL SECURITY applies to it, so every fabricated fixture is inserted
--     THROUGH the tenant policies (tenant context set per organization).
--   * The lookup itself runs as m1s_lookup_owner (SECURITY DEFINER, BYPASSRLS).
--
-- Everything runs in ONE transaction that always ends in ROLLBACK (also on any
-- error: psql stops and the open transaction is discarded). Fabricated data
-- only (@m1.test, M1_ORG_*, M1-EMP-001, M1-FIXTURE-HASH-*). Password hashes are
-- compared inside SQL and never shown. Post-checks (separate read-only
-- transaction) confirm nothing remained. Identity counters (users, roles,
-- employees) do advance: PostgreSQL never rolls back nextval (reported as INFO).
--
-- NOT TESTABLE without the platform role (reported as NOT TESTED, never PASS):
--   E10 SUPER_ADMIN lookup without organization code, I09 SUPER_ADMIN excluded
--   with an organization code, T05 a platform member MAY create a SUPER_ADMIN.
--   A SUPER_ADMIN row (organization NULL) needs BYPASSRLS AND membership in
--   ai_call_platform (or a superuser); both are unavailable here by design.
--
-- Exit code 0 = all checks and post-checks passed. Exit code 3 = guard
-- refusal, error, any FAIL, or unexpected number of checks.
-- =============================================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\pset footer off
\pset null '(null)'

\set m1t_expected_checks 44
\set m1t_expected_post 7

-- -----------------------------------------------------------------------------
-- Guards
-- -----------------------------------------------------------------------------
DO $guard$
DECLARE
    v_fn oid := pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)');
BEGIN
    IF pg_catalog.current_database() <> 'ai_call_m1_scratch' THEN
        RAISE EXCEPTION 'M1R RUNTIME: BLOCKED - connect to ai_call_m1_scratch only (connected to %)', pg_catalog.current_database();
    END IF;
    IF session_user <> 'm1s_tester' OR current_user <> session_user THEN
        RAISE EXCEPTION 'M1R RUNTIME: BLOCKED - run as m1s_tester, not under SET ROLE';
    END IF;
    IF COALESCE((SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = session_user), TRUE) THEN
        RAISE EXCEPTION 'M1R RUNTIME: BLOCKED - the tester must be neither SUPERUSER nor BYPASSRLS';
    END IF;
    IF pg_catalog.current_setting('standard_conforming_strings') <> 'on' THEN
        RAISE EXCEPTION 'M1R RUNTIME: BLOCKED - standard_conforming_strings must be on';
    END IF;
    IF NOT pg_catalog.pg_has_role('m1s_tester', 'm1s_migrator', 'SET')
       OR pg_catalog.pg_has_role('m1s_tester', 'm1s_migrator', 'USAGE') THEN
        RAISE EXCEPTION 'M1R RUNTIME: BLOCKED - m1s_tester needs SET (and no INHERIT) on m1s_migrator: run action=grant_tester first';
    END IF;
    IF pg_catalog.pg_has_role('m1s_tester', 'm1s_lookup_owner', 'MEMBER') THEN
        RAISE EXCEPTION 'M1R RUNTIME: BLOCKED - m1s_tester can reach m1s_lookup_owner; this is never allowed';
    END IF;
    IF pg_catalog.pg_has_role('m1s_tester', 'ai_call_app', 'MEMBER') OR pg_catalog.pg_has_role('m1s_tester', 'ai_call_platform', 'MEMBER') THEN
        RAISE EXCEPTION 'M1R RUNTIME: BLOCKED - m1s_tester must not belong to ai_call_app or ai_call_platform';
    END IF;
    IF v_fn IS NULL OR NOT pg_catalog.has_function_privilege('m1s_tester', v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION 'M1R RUNTIME: BLOCKED - temporary EXECUTE for m1s_tester missing: run action=grant_tester first';
    END IF;
    IF (SELECT pg_catalog.pg_get_userbyid(proowner) FROM pg_catalog.pg_proc WHERE oid = v_fn) <> 'm1s_lookup_owner'
       OR NOT COALESCE((SELECT pg_catalog.translate(proconfig[1], ' "', '') = 'search_path=pg_catalog,pg_temp'
                        FROM pg_catalog.pg_proc WHERE oid = v_fn), FALSE) THEN
        RAISE EXCEPTION 'M1R RUNTIME: BLOCKED - DD-04 transfer not done (owner / search_path)';
    END IF;
    -- Freshness through the lookup itself (it sees every row): no fixture identity may exist yet.
    IF EXISTS (SELECT 1 FROM pg_catalog.unnest(ARRAY['shared@m1.test', 'only-a@m1.test', 'inactive@m1.test',
                    'suspended@m1.test', 'other-b@m1.test', 'org-c@m1.test', 'm1-emp-001']) AS i(ident),
                    LATERAL public.auth_find_login_accounts(i.ident, NULL) f) THEN
        RAISE EXCEPTION 'M1R RUNTIME: BLOCKED - fixture identifiers already exist; this is not a clean scratch state';
    END IF;
END
$guard$;

-- =============================================================================
-- ONE transaction - always ROLLBACK
-- =============================================================================
\echo ''
\echo '=== M1R RUNTIME: fabricated fixtures inside one transaction (will be rolled back) ==='
BEGIN;

SELECT pg_catalog.set_config('app.current_organization_id', '', true) AS m1_clr1,
       pg_catalog.set_config('app.current_user_id', '', true)         AS m1_clr2
\gset
SELECT CASE WHEN COALESCE(pg_catalog.current_setting('app.current_organization_id', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('app.current_user_id', true), '') = ''
            THEN 'true' ELSE 'false' END AS m1_c00_ok,
       CASE WHEN public.app_current_organization_id() IS NULL AND public.app_current_user_id() IS NULL
            THEN 'true' ELSE 'false' END AS m1_c01_ok
\gset

-- ---- act as the table owner WITHOUT BYPASSRLS (forced RLS applies) ----------
SET LOCAL ROLE m1s_migrator;

DO $fresh$
DECLARE
    v_org text;
    v_n   bigint;
BEGIN
    IF EXISTS (SELECT 1 FROM public.roles WHERE role_name LIKE 'M1 fixture%') THEN
        RAISE EXCEPTION 'M1R RUNTIME: fixture role rows already exist';
    END IF;
    FOREACH v_org IN ARRAY ARRAY['M1_ORG_A', 'M1_ORG_B', 'M1_ORG_C'] LOOP
        PERFORM pg_catalog.set_config('app.current_organization_id', v_org, true);
        SELECT (SELECT count(*) FROM public.organizations) + (SELECT count(*) FROM public.users)
               + (SELECT count(*) FROM public.employees) INTO v_n;
        IF v_n > 0 THEN
            RAISE EXCEPTION 'M1R RUNTIME: rows already exist for fixture organization %', v_org;
        END IF;
    END LOOP;
    PERFORM pg_catalog.set_config('app.current_organization_id', '', true);
END
$fresh$;

-- Identity sequences of the three tables that receive fixture rows: migrations
-- 002/003/005 declare roles.role_id, users.user_id and employees.employee_id
-- GENERATED ALWAYS AS IDENTITY (default name <table>_<column>_seq), and
-- migration 012 grants USAGE on them by these names. nextval is never rolled
-- back, so before/after values are reported as INFO only.
SELECT r.last_value AS m1_seq_roles_before,     r.is_called AS m1_seq_roles_called_before,
       u.last_value AS m1_seq_users_before,     u.is_called AS m1_seq_users_called_before,
       e.last_value AS m1_seq_employees_before, e.is_called AS m1_seq_employees_called_before,
       CASE WHEN pg_catalog.pg_get_serial_sequence('public.roles', 'role_id')         = 'public.roles_role_id_seq'
             AND pg_catalog.pg_get_serial_sequence('public.users', 'user_id')         = 'public.users_user_id_seq'
             AND pg_catalog.pg_get_serial_sequence('public.employees', 'employee_id') = 'public.employees_employee_id_seq'
            THEN 'true' ELSE 'false' END AS m1_seq_names_ok
FROM public.roles_role_id_seq r, public.users_user_id_seq u, public.employees_employee_id_seq e
\gset

-- roles has no RLS (global reference data). Seeded codes are reused unchanged.
INSERT INTO public.roles (role_code, role_name)
VALUES ('SUPER_ADMIN', 'M1 fixture SUPER_ADMIN'), ('EMPLOYEE', 'M1 fixture EMPLOYEE')
ON CONFLICT (role_code) DO NOTHING;

-- Organization A: inserted THROUGH RLS (WITH CHECK needs the matching context).
SELECT pg_catalog.set_config('app.current_organization_id', 'M1_ORG_A', true) AS m1_ctx \gset
INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('M1_ORG_A', 'M1 Fixture Org A', 'M1A', 'active');
INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT 'M1_ORG_A', r.role_id, v.full_name, v.email, 'M1-FIXTURE-HASH-' || v.tag, v.status
FROM (VALUES ('M1 Shared A',    'shared@m1.test',    'A1', 'active'),
             ('M1 Only A',      'only-a@m1.test',    'A2', 'active'),
             ('M1 Inactive A',  'inactive@m1.test',  'A3', 'inactive'),
             ('M1 Suspended A', 'suspended@m1.test', 'A4', 'suspended')) AS v(full_name, email, tag, status)
JOIN public.roles r ON r.role_code = 'EMPLOYEE';
INSERT INTO public.employees (organization_id, user_id, employee_code, full_name)
SELECT 'M1_ORG_A', u.user_id, 'M1-EMP-001', 'M1 Only A' FROM public.users u WHERE u.email = 'only-a@m1.test';
SELECT (SELECT user_id FROM public.users WHERE email = 'shared@m1.test')    AS m1_uid_shared_a,
       (SELECT user_id FROM public.users WHERE email = 'only-a@m1.test')    AS m1_uid_only_a,
       (SELECT user_id FROM public.users WHERE email = 'inactive@m1.test')  AS m1_uid_inactive,
       (SELECT user_id FROM public.users WHERE email = 'suspended@m1.test') AS m1_uid_suspended
\gset

-- Organization B.
SELECT pg_catalog.set_config('app.current_organization_id', 'M1_ORG_B', true) AS m1_ctx \gset
INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('M1_ORG_B', 'M1 Fixture Org B', 'M1B', 'active');
INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT 'M1_ORG_B', r.role_id, v.full_name, v.email, 'M1-FIXTURE-HASH-' || v.tag, 'active'
FROM (VALUES ('M1 Shared B', 'shared@m1.test', 'B1'), ('M1 Other B', 'other-b@m1.test', 'B2')) AS v(full_name, email, tag)
JOIN public.roles r ON r.role_code = 'EMPLOYEE';
SELECT (SELECT user_id FROM public.users WHERE email = 'shared@m1.test')  AS m1_uid_shared_b,
       (SELECT user_id FROM public.users WHERE email = 'other-b@m1.test') AS m1_uid_other_b
\gset

-- Organization C (suspended organization, active user).
SELECT pg_catalog.set_config('app.current_organization_id', 'M1_ORG_C', true) AS m1_ctx \gset
INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('M1_ORG_C', 'M1 Fixture Org C', 'M1C', 'suspended');
INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT 'M1_ORG_C', r.role_id, 'M1 Org C User', 'org-c@m1.test', 'M1-FIXTURE-HASH-C1', 'active'
FROM public.roles r WHERE r.role_code = 'EMPLOYEE';
SELECT (SELECT user_id FROM public.users WHERE email = 'org-c@m1.test') AS m1_uid_org_c
\gset

\echo 'Fixture user ids captured (organization A x4, B x2, C x1; no SUPER_ADMIN row - not creatable without the platform role).'

-- ---- tenant visibility and forced RLS on the owner ------------------------
SELECT pg_catalog.set_config('app.current_organization_id', 'M1_ORG_A', true) AS m1_ctx \gset
SELECT (SELECT count(*) FROM public.users)                                         AS m1_v01_users_a,
       (SELECT count(*) FROM public.users WHERE organization_id <> 'M1_ORG_A')      AS m1_v01_other,
       (SELECT count(*) FROM public.employees)                                     AS m1_v02_emp_a,
       (SELECT count(*) FROM public.organizations)                                 AS m1_v03_org_a,
       (SELECT count(*) FROM public.organizations WHERE organization_id = 'M1_ORG_A') AS m1_v03_org_a_self
\gset
SELECT pg_catalog.set_config('app.current_organization_id', 'M1_ORG_B', true) AS m1_ctx \gset
SELECT (SELECT count(*) FROM public.users) AS m1_v04_users_b
\gset
SELECT pg_catalog.set_config('app.current_organization_id', '', true) AS m1_ctx \gset
SELECT (SELECT count(*) FROM public.users)         AS m1_f01_users,
       (SELECT count(*) FROM public.employees)     AS m1_f02_emp,
       (SELECT count(*) FROM public.organizations) AS m1_f03_org
\gset

-- ---- cross-tenant writes under organization A context ----------------------
SELECT pg_catalog.set_config('app.current_organization_id', 'M1_ORG_A', true) AS m1_ctx \gset
WITH upd AS (
    UPDATE public.users SET full_name = 'M1 Cross Tenant Attempt' WHERE organization_id = 'M1_ORG_B' RETURNING 1
)
SELECT count(*) AS m1_x01_updated FROM upd
\gset

DO $xtenant$
DECLARE
    o text;
BEGIN
    BEGIN
        INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
        SELECT 'M1_ORG_B', r.role_id, 'M1 X02', 'x02@m1.test', 'M1-FIXTURE-HASH-X2', 'active'
        FROM public.roles r WHERE r.role_code = 'EMPLOYEE';
        o := 'NOT REFUSED';
    EXCEPTION WHEN OTHERS THEN
        o := CASE WHEN SQLSTATE = '42501' AND SQLERRM LIKE 'new row violates row-level security policy%'
                  THEN 'refused by RLS' ELSE 'unexpected ' || SQLSTATE END;
    END;
    PERFORM pg_catalog.set_config('m1r.x02', o, true);
END
$xtenant$;

-- ---- SUPER_ADMIN trigger (migration 012): non-platform caller is refused -----
DO $trigger$
DECLARE
    v_sa       bigint;
    v_emp      bigint;
    v_inactive bigint;
    v_rows     bigint;
    o          text;
BEGIN
    SELECT role_id INTO v_sa  FROM public.roles WHERE role_code = 'SUPER_ADMIN';
    SELECT role_id INTO v_emp FROM public.roles WHERE role_code = 'EMPLOYEE';
    SELECT user_id INTO v_inactive FROM public.users WHERE email = 'inactive@m1.test';   -- context M1_ORG_A

    -- T01: create a SUPER_ADMIN (organization NULL). BEFORE triggers run before the RLS check.
    BEGIN
        INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
        VALUES (NULL, v_sa, 'M1 T01', 't01@m1.test', 'M1-FIXTURE-HASH-T1', 'active');
        o := 'NOT REFUSED';
    EXCEPTION WHEN OTHERS THEN
        o := CASE WHEN SQLSTATE = '42501' AND SQLERRM LIKE 'Only the platform role may%'
                  THEN 'refused by trigger' ELSE 'unexpected ' || SQLSTATE END;
    END;
    PERFORM pg_catalog.set_config('m1r.t01', o, true);

    -- T02: promote an organization user to SUPER_ADMIN.
    BEGIN
        UPDATE public.users SET role_id = v_sa, organization_id = NULL WHERE user_id = v_inactive;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        o := CASE WHEN v_rows = 0 THEN 'no row matched' ELSE 'NOT REFUSED' END;
    EXCEPTION WHEN OTHERS THEN
        o := CASE WHEN SQLSTATE = '42501' AND SQLERRM LIKE 'Only the platform role may%'
                  THEN 'refused by trigger' ELSE 'unexpected ' || SQLSTATE END;
    END;
    PERFORM pg_catalog.set_config('m1r.t02', o, true);

    -- T03: SUPER_ADMIN with an organization violates decision 9.
    BEGIN
        INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
        VALUES ('M1_ORG_A', v_sa, 'M1 T03', 't03@m1.test', 'M1-FIXTURE-HASH-T3', 'active');
        o := 'NOT REFUSED';
    EXCEPTION WHEN OTHERS THEN
        o := CASE WHEN SQLSTATE = '23514' AND SQLERRM LIKE 'A SUPER_ADMIN account must not belong%'
                  THEN 'refused by trigger' ELSE 'unexpected ' || SQLSTATE END;
    END;
    PERFORM pg_catalog.set_config('m1r.t03', o, true);

    -- T04: a non-SUPER_ADMIN role without an organization violates decision 9.
    BEGIN
        INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
        VALUES (NULL, v_emp, 'M1 T04', 't04@m1.test', 'M1-FIXTURE-HASH-T4', 'active');
        o := 'NOT REFUSED';
    EXCEPTION WHEN OTHERS THEN
        o := CASE WHEN SQLSTATE = '23514' AND SQLERRM LIKE 'Role % requires an organization%'
                  THEN 'refused by trigger' ELSE 'unexpected ' || SQLSTATE END;
    END;
    PERFORM pg_catalog.set_config('m1r.t04', o, true);
END
$trigger$;

-- ---- temporary SELECT for the tester (rolled back with everything else) ----
GRANT SELECT ON public.users, public.employees, public.organizations TO m1s_tester;
SELECT pg_catalog.set_config('app.current_organization_id', '', true) AS m1_ctx \gset

-- ---- back to the plain tester identity ------------------------------------
RESET ROLE;

-- Direct reads as a non-owner, non-BYPASSRLS grantee without tenant context.
DO $direct$
DECLARE
    t       text;
    n       bigint;
    outcome text;
BEGIN
    FOREACH t IN ARRAY ARRAY['users', 'employees', 'organizations'] LOOP
        BEGIN
            EXECUTE pg_catalog.format('SELECT count(*) FROM public.%I', t) INTO n;
            outcome := 'rows=' || n;
        EXCEPTION WHEN insufficient_privilege THEN
            outcome := 'denied';
        END;
        PERFORM pg_catalog.set_config('m1r.direct_' || t, outcome, true);
    END LOOP;
END
$direct$;

-- The tester must not be able to become the BYPASSRLS lookup owner.
DO $setrole$
DECLARE
    o text;
BEGIN
    BEGIN
        EXECUTE 'SET LOCAL ROLE m1s_lookup_owner';
        o := 'NOT REFUSED';
        EXECUTE 'RESET ROLE';
    EXCEPTION WHEN insufficient_privilege THEN
        o := 'refused';
    END;
    PERFORM pg_catalog.set_config('m1r.b02', o, true);
END
$setrole$;

WITH
expected_hash(user_id, password_hash) AS (
    VALUES (:m1_uid_shared_a::bigint,  'M1-FIXTURE-HASH-A1'),
           (:m1_uid_shared_b::bigint,  'M1-FIXTURE-HASH-B1'),
           (:m1_uid_only_a::bigint,    'M1-FIXTURE-HASH-A2'),
           (:m1_uid_inactive::bigint,  'M1-FIXTURE-HASH-A3'),
           (:m1_uid_suspended::bigint, 'M1-FIXTURE-HASH-A4'),
           (:m1_uid_other_b::bigint,   'M1-FIXTURE-HASH-B2'),
           (:m1_uid_org_c::bigint,     'M1-FIXTURE-HASH-C1')
),
direct(tbl, outcome) AS (
    VALUES ('users',         COALESCE(pg_catalog.current_setting('m1r.direct_users', true), 'not run')),
           ('employees',     COALESCE(pg_catalog.current_setting('m1r.direct_employees', true), 'not run')),
           ('organizations', COALESCE(pg_catalog.current_setting('m1r.direct_organizations', true), 'not run'))
),
only_a      AS (SELECT * FROM public.auth_find_login_accounts('only-a@m1.test', NULL)),
emp_code    AS (SELECT * FROM public.auth_find_login_accounts('  m1-emp-001 ', NULL)),
email_ci    AS (SELECT * FROM public.auth_find_login_accounts('  ONLY-A@M1.TEST ', NULL)),
shared_all  AS (SELECT * FROM public.auth_find_login_accounts('shared@m1.test', NULL)),
shared_a    AS (SELECT * FROM public.auth_find_login_accounts('shared@m1.test', 'M1A')),
shared_b    AS (SELECT * FROM public.auth_find_login_accounts('shared@m1.test', ' M1B ')),
shared_lc   AS (SELECT * FROM public.auth_find_login_accounts('shared@m1.test', 'm1a')),
inactive    AS (SELECT * FROM public.auth_find_login_accounts('inactive@m1.test', NULL)),
suspended   AS (SELECT * FROM public.auth_find_login_accounts('suspended@m1.test', NULL)),
org_c       AS (SELECT * FROM public.auth_find_login_accounts('org-c@m1.test', NULL)),
unknown     AS (SELECT * FROM public.auth_find_login_accounts('nobody@m1.test', NULL)),
wrong_org   AS (SELECT * FROM public.auth_find_login_accounts('only-a@m1.test', 'M1B')),
no_org      AS (SELECT * FROM public.auth_find_login_accounts('only-a@m1.test', 'NOPE-M1')),
blank_empty AS (SELECT * FROM public.auth_find_login_accounts('', NULL)),
blank_space AS (SELECT * FROM public.auth_find_login_accounts('   ', NULL)),
blank_null  AS (SELECT * FROM public.auth_find_login_accounts(NULL, NULL)),
all_rows AS (
    SELECT 'only_a' AS src, * FROM only_a        UNION ALL SELECT 'emp_code', * FROM emp_code
    UNION ALL SELECT 'email_ci', * FROM email_ci     UNION ALL SELECT 'shared_all', * FROM shared_all
    UNION ALL SELECT 'shared_a', * FROM shared_a     UNION ALL SELECT 'shared_b', * FROM shared_b
    UNION ALL SELECT 'shared_lc', * FROM shared_lc   UNION ALL SELECT 'inactive', * FROM inactive
    UNION ALL SELECT 'suspended', * FROM suspended   UNION ALL SELECT 'org_c', * FROM org_c
    UNION ALL SELECT 'unknown', * FROM unknown       UNION ALL SELECT 'wrong_org', * FROM wrong_org
    UNION ALL SELECT 'no_org', * FROM no_org         UNION ALL SELECT 'blank_empty', * FROM blank_empty
    UNION ALL SELECT 'blank_space', * FROM blank_space UNION ALL SELECT 'blank_null', * FROM blank_null
),
checks(id, cls, descr, ok) AS (
    VALUES
    -- context
    ('C00', 'context', 'tenant settings empty after the transaction-local clear', :'m1_c00_ok'::boolean),
    ('C01', 'context', 'app_current_organization_id() and app_current_user_id() return NULL', :'m1_c01_ok'::boolean),
    ('C02', 'context', 'caller is m1s_tester: not SUPERUSER/BYPASSRLS, no app/platform membership, cannot reach m1s_lookup_owner, does not inherit m1s_migrator',
        current_user = 'm1s_tester' AND session_user = 'm1s_tester'
        AND NOT COALESCE((SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user), TRUE)
        AND NOT pg_catalog.pg_has_role('m1s_tester', 'ai_call_app', 'MEMBER')
        AND NOT pg_catalog.pg_has_role('m1s_tester', 'ai_call_platform', 'MEMBER')
        AND NOT pg_catalog.pg_has_role('m1s_tester', 'm1s_lookup_owner', 'MEMBER')
        AND NOT pg_catalog.pg_has_role('m1s_tester', 'm1s_migrator', 'USAGE')),
    ('C03', 'context', 'tenant context still empty for the tester',
        COALESCE(pg_catalog.current_setting('app.current_organization_id', true), '') = ''
        AND COALESCE(pg_catalog.current_setting('app.current_user_id', true), '') = ''
        AND public.app_current_organization_id() IS NULL AND public.app_current_user_id() IS NULL),
    -- lookup behaviour
    ('C10', 'lookup', 'email lookup without tenant context returns exactly the fabricated account',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_only_a) FROM only_a)),
    ('C11', 'lookup', 'returned password hash equals the fabricated hash (Boolean comparison only)',
        (SELECT count(*) = 1 AND bool_and(password_hash = 'M1-FIXTURE-HASH-A2') FROM only_a)),
    ('C12', 'lookup', 'returned fields: organization M1_ORG_A active, role EMPLOYEE, user active',
        (SELECT count(*) = 1 AND bool_and(organization_id = 'M1_ORG_A' AND organization_status = 'active'
                                           AND role_code = 'EMPLOYEE' AND user_status = 'active') FROM only_a)),
    ('C13', 'lookup', 'employee-code lookup (case and surrounding spaces ignored) returns the same account',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_only_a) FROM emp_code)),
    ('C14', 'lookup', 'email lookup ignores case and surrounding spaces',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_only_a) FROM email_ci)),
    ('D10', 'lookup', 'ambiguous: same email in two organizations, no organization code -> both accounts',
        (SELECT count(*) = 2 AND bool_or(user_id = :m1_uid_shared_a AND organization_id = 'M1_ORG_A')
                AND bool_or(user_id = :m1_uid_shared_b AND organization_id = 'M1_ORG_B') FROM shared_all)),
    ('D11', 'lookup', 'organization code M1A selects only the org A account',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_shared_a) FROM shared_a)),
    ('D12', 'lookup', 'organization code '' M1B '' (trimmed by the function) selects only the org B account',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_shared_b) FROM shared_b)),
    ('E11', 'lookup', 'inactive user returned with user_status inactive (not hidden)',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_inactive AND user_status = 'inactive') FROM inactive)),
    ('E12', 'lookup', 'suspended user returned with user_status suspended (not hidden)',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_suspended AND user_status = 'suspended') FROM suspended)),
    ('E13', 'lookup', 'user of a suspended organization returned with organization_status suspended',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_org_c AND organization_status = 'suspended'
                                           AND user_status = 'active') FROM org_c)),
    -- zero-row
    ('D20', 'zero-row', 'organization code is case-sensitive: m1a returns 0 rows', (SELECT count(*) = 0 FROM shared_lc)),
    ('E20', 'zero-row', 'unknown identifier returns 0 rows',                       (SELECT count(*) = 0 FROM unknown)),
    ('E22', 'zero-row', 'non-existent organization code returns 0 rows',           (SELECT count(*) = 0 FROM no_org)),
    ('E24', 'zero-row', 'empty identifier returns 0 rows',                         (SELECT count(*) = 0 FROM blank_empty)),
    ('E25', 'zero-row', 'blank (spaces only) identifier returns 0 rows',           (SELECT count(*) = 0 FROM blank_space)),
    ('E26', 'zero-row', 'NULL identifier returns 0 rows',                          (SELECT count(*) = 0 FROM blank_null)),
    -- isolation through the lookup
    ('I01', 'isolation', 'only-a lookups (email, employee code, case/trim) return no other account',
        NOT EXISTS (SELECT 1 FROM all_rows WHERE src IN ('only_a', 'emp_code', 'email_ci') AND user_id <> :m1_uid_only_a)),
    ('I02', 'isolation', 'shared-email lookups return only the two shared accounts, each org code only its own',
        NOT EXISTS (SELECT 1 FROM shared_all WHERE user_id NOT IN (:m1_uid_shared_a, :m1_uid_shared_b))
        AND NOT EXISTS (SELECT 1 FROM shared_a WHERE user_id <> :m1_uid_shared_a)
        AND NOT EXISTS (SELECT 1 FROM shared_b WHERE user_id <> :m1_uid_shared_b)),
    ('I03', 'isolation', 'every returned row is a known fixture account carrying its own hash (compared, never shown)',
        NOT EXISTS (SELECT 1 FROM all_rows r LEFT JOIN expected_hash e ON e.user_id = r.user_id
                    WHERE e.user_id IS NULL OR r.password_hash IS DISTINCT FROM e.password_hash)),
    ('I07', 'isolation', 'unrelated accounts (other-b, org-c) never appear in other lookups',
        NOT EXISTS (SELECT 1 FROM all_rows WHERE user_id = :m1_uid_other_b)
        AND NOT EXISTS (SELECT 1 FROM all_rows WHERE src <> 'org_c' AND user_id = :m1_uid_org_c)),
    ('I08', 'isolation', 'wrong organization code (M1B for an org A account) returns 0 rows', (SELECT count(*) = 0 FROM wrong_org)),
    -- RLS for a non-owner, non-BYPASSRLS grantee (same policies apply to ai_call_app: all policies are TO PUBLIC)
    ('R04', 'rls', pg_catalog.format('direct read of public.users without context: RLS hides every row (outcome: %s)',
                                     (SELECT outcome FROM direct WHERE tbl = 'users')),
        (SELECT outcome = 'rows=0' FROM direct WHERE tbl = 'users')),
    ('R05', 'rls', pg_catalog.format('direct read of public.employees without context: RLS hides every row (outcome: %s)',
                                     (SELECT outcome FROM direct WHERE tbl = 'employees')),
        (SELECT outcome = 'rows=0' FROM direct WHERE tbl = 'employees')),
    ('R06', 'rls', pg_catalog.format('direct read of public.organizations without context: RLS hides every row (outcome: %s)',
                                     (SELECT outcome FROM direct WHERE tbl = 'organizations')),
        (SELECT outcome = 'rows=0' FROM direct WHERE tbl = 'organizations')),
    -- FORCE ROW LEVEL SECURITY on the table owner (m1s_migrator, no BYPASSRLS)
    ('F01', 'force', 'table owner without context sees 0 users (FORCE RLS)',         :m1_f01_users = 0),
    ('F02', 'force', 'table owner without context sees 0 employees (FORCE RLS)',     :m1_f02_emp = 0),
    ('F03', 'force', 'table owner without context sees 0 organizations (FORCE RLS)', :m1_f03_org = 0),
    -- tenant visibility
    ('V01', 'visibility', 'context M1_ORG_A: exactly the 4 org A users, no other organization', :m1_v01_users_a = 4 AND :m1_v01_other = 0),
    ('V02', 'visibility', 'context M1_ORG_A: exactly 1 employee',                               :m1_v02_emp_a = 1),
    ('V03', 'visibility', 'context M1_ORG_A: only its own organization row',                    :m1_v03_org_a = 1 AND :m1_v03_org_a_self = 1),
    ('V04', 'visibility', 'context M1_ORG_B: exactly the 2 org B users',                        :m1_v04_users_b = 2),
    -- cross-tenant writes
    ('X01', 'cross-tenant', 'context M1_ORG_A: UPDATE of org B users affects 0 rows',           :m1_x01_updated = 0),
    ('X02', 'cross-tenant', pg_catalog.format('context M1_ORG_A: INSERT of an org B user is refused by RLS (outcome: %s)',
                                              COALESCE(pg_catalog.current_setting('m1r.x02', true), 'not run')),
        COALESCE(pg_catalog.current_setting('m1r.x02', true), '') = 'refused by RLS'),
    -- SUPER_ADMIN trigger
    ('T01', 'trigger', pg_catalog.format('non-platform role cannot create a SUPER_ADMIN (outcome: %s)',
                                         COALESCE(pg_catalog.current_setting('m1r.t01', true), 'not run')),
        COALESCE(pg_catalog.current_setting('m1r.t01', true), '') = 'refused by trigger'),
    ('T02', 'trigger', pg_catalog.format('non-platform role cannot promote a user to SUPER_ADMIN (outcome: %s)',
                                         COALESCE(pg_catalog.current_setting('m1r.t02', true), 'not run')),
        COALESCE(pg_catalog.current_setting('m1r.t02', true), '') = 'refused by trigger'),
    ('T03', 'trigger', pg_catalog.format('SUPER_ADMIN with an organization is rejected (outcome: %s)',
                                         COALESCE(pg_catalog.current_setting('m1r.t03', true), 'not run')),
        COALESCE(pg_catalog.current_setting('m1r.t03', true), '') = 'refused by trigger'),
    ('T04', 'trigger', pg_catalog.format('non-SUPER_ADMIN role without an organization is rejected (outcome: %s)',
                                         COALESCE(pg_catalog.current_setting('m1r.t04', true), 'not run')),
        COALESCE(pg_catalog.current_setting('m1r.t04', true), '') = 'refused by trigger'),
    -- lookup-owner bypass confined to the function
    ('B01', 'bypass', 'RLS bypass is confined to the function: tester direct read sees 0 users, the lookup still finds the account',
        (SELECT outcome = 'rows=0' FROM direct WHERE tbl = 'users') AND (SELECT count(*) = 1 FROM only_a)),
    ('B02', 'bypass', pg_catalog.format('tester cannot SET ROLE m1s_lookup_owner (outcome: %s)',
                                        COALESCE(pg_catalog.current_setting('m1r.b02', true), 'not run')),
        COALESCE(pg_catalog.current_setting('m1r.b02', true), '') = 'refused')
)
SELECT count(*)                                                       AS m1t_total,
       count(*) FILTER (WHERE NOT COALESCE(ok, FALSE))                AS m1t_failed,
       count(*) FILTER (WHERE cls IN ('isolation', 'rls', 'force', 'visibility', 'cross-tenant', 'bypass')
                          AND NOT COALESCE(ok, FALSE))                AS m1t_critical_failed,
       pg_catalog.string_agg(pg_catalog.format('%s  %s  [%s]  %s', CASE WHEN COALESCE(ok, FALSE) THEN 'PASS' ELSE 'FAIL' END,
                                               id, cls, descr), E'\n' ORDER BY id) AS m1t_report
FROM checks
\gset

RESET ROLE;
ROLLBACK;

\echo ''
\echo '=== M1R RUNTIME CHECKS (fixtures already rolled back) ==='
\echo :m1t_report
\echo ''
\echo 'NOT TESTED  E10  SUPER_ADMIN lookup without organization code (needs a SUPER_ADMIN row: platform role required)'
\echo 'NOT TESTED  I09  SUPER_ADMIN excluded when an organization code is given (same reason)'
\echo 'NOT TESTED  T05  a member of ai_call_platform MAY create a SUPER_ADMIN (no platform login available)'

-- =============================================================================
-- Post-checks: nothing persisted (separate read-only transaction)
-- =============================================================================
BEGIN READ ONLY;

SELECT CASE WHEN current_user = session_user THEN 'true' ELSE 'false' END AS m1_p05_ok,
       CASE WHEN COALESCE(pg_catalog.current_setting('app.current_organization_id', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('app.current_user_id', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('m1r.x02', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('m1r.t01', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('m1r.t02', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('m1r.t03', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('m1r.t04', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('m1r.b02', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('m1r.direct_users', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('m1r.direct_employees', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('m1r.direct_organizations', true), '') = ''
            THEN 'true' ELSE 'false' END AS m1_p06_ok,
       CASE WHEN NOT pg_catalog.has_table_privilege('m1s_tester', 'public.users', 'SELECT')
             AND NOT pg_catalog.has_table_privilege('m1s_tester', 'public.employees', 'SELECT')
             AND NOT pg_catalog.has_table_privilege('m1s_tester', 'public.organizations', 'SELECT')
            THEN 'true' ELSE 'false' END AS m1_p07_ok,
       CASE WHEN NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(ARRAY['shared@m1.test', 'only-a@m1.test', 'inactive@m1.test',
                                 'suspended@m1.test', 'other-b@m1.test', 'org-c@m1.test', 'x02@m1.test',
                                 't01@m1.test', 't03@m1.test', 't04@m1.test']) AS i(ident),
                                 LATERAL public.auth_find_login_accounts(i.ident, NULL) f)
            THEN 'true' ELSE 'false' END AS m1_p01_lookup_ok,
       CASE WHEN NOT EXISTS (SELECT 1 FROM public.auth_find_login_accounts('m1-emp-001', NULL))
            THEN 'true' ELSE 'false' END AS m1_p02_lookup_ok
\gset

SET LOCAL ROLE m1s_migrator;
DO $leftover$
DECLARE
    v_org text;
    v_users bigint := 0;
    v_emp   bigint := 0;
    v_orgs  bigint := 0;
BEGIN
    FOREACH v_org IN ARRAY ARRAY['M1_ORG_A', 'M1_ORG_B', 'M1_ORG_C'] LOOP
        PERFORM pg_catalog.set_config('app.current_organization_id', v_org, true);
        v_users := v_users + (SELECT count(*) FROM public.users);
        v_emp   := v_emp   + (SELECT count(*) FROM public.employees);
        v_orgs  := v_orgs  + (SELECT count(*) FROM public.organizations);
    END LOOP;
    PERFORM pg_catalog.set_config('m1r.left_users', v_users::text, true);
    PERFORM pg_catalog.set_config('m1r.left_emp', v_emp::text, true);
    PERFORM pg_catalog.set_config('m1r.left_orgs', v_orgs::text, true);
END
$leftover$;
SELECT pg_catalog.current_setting('m1r.left_users')::bigint                       AS m1_left_users,
       pg_catalog.current_setting('m1r.left_emp')::bigint                         AS m1_left_emp,
       pg_catalog.current_setting('m1r.left_orgs')::bigint                        AS m1_left_orgs,
       (SELECT count(*) FROM public.roles WHERE role_name LIKE 'M1 fixture%')     AS m1_left_roles,
       r.last_value AS m1_seq_roles_after,     r.is_called AS m1_seq_roles_called_after,
       u.last_value AS m1_seq_users_after,     u.is_called AS m1_seq_users_called_after,
       e.last_value AS m1_seq_employees_after, e.is_called AS m1_seq_employees_called_after
FROM public.roles_role_id_seq r, public.users_user_id_seq u, public.employees_employee_id_seq e
\gset
RESET ROLE;
ROLLBACK;

WITH checks(id, descr, ok) AS (
    VALUES
    ('P01', 'no fixture users remain (lookup sees all rows; per-organization count as table owner)',
        :'m1_p01_lookup_ok'::boolean AND :m1_left_users = 0),
    ('P02', 'no fixture employee remains', :'m1_p02_lookup_ok'::boolean AND :m1_left_emp = 0),
    ('P03', 'no fixture organization remains (M1_ORG_A/B/C)', :m1_left_orgs = 0),
    ('P04', 'no fixture role rows remain (M1 fixture SUPER_ADMIN / EMPLOYEE)', :m1_left_roles = 0),
    ('P05', 'role switch ended (current_user = session_user)', :'m1_p05_ok'::boolean),
    -- P06 in two parts: the fixture transaction's settings were captured at the
    -- start of the post-check transaction (m1_p06_ok); the post-check
    -- transaction's own settings (app.current_organization_id, m1r.left_*) are
    -- evaluated here, after its ROLLBACK.
    ('P06', 'tenant settings, the 9 m1r.* outcome settings and the 3 m1r.left_* counts are empty again after their transactions rolled back',
        :'m1_p06_ok'::boolean
        AND COALESCE(pg_catalog.current_setting('app.current_organization_id', true), '') = ''
        AND COALESCE(pg_catalog.current_setting('app.current_user_id', true), '') = ''
        AND COALESCE(pg_catalog.current_setting('m1r.left_users', true), '') = ''
        AND COALESCE(pg_catalog.current_setting('m1r.left_emp', true), '') = ''
        AND COALESCE(pg_catalog.current_setting('m1r.left_orgs', true), '') = ''),
    ('P07', 'the temporary SELECT grants to m1s_tester were rolled back', :'m1_p07_ok'::boolean)
)
SELECT count(*)                                         AS m1t_post_total,
       count(*) FILTER (WHERE NOT COALESCE(ok, FALSE))  AS m1t_post_failed,
       pg_catalog.string_agg(pg_catalog.format('%s  %s  %s', CASE WHEN COALESCE(ok, FALSE) THEN 'PASS' ELSE 'FAIL' END, id, descr),
                             E'\n' ORDER BY id)          AS m1t_post_report
FROM checks
\gset

\echo ''
\echo '=== M1R POST-CHECK: nothing persisted ==='
\echo :m1t_post_report
\echo 'INFO  identity counters before -> after (last_value, is_called; never rolled back by PostgreSQL):'
\echo 'INFO    public.roles_role_id_seq        ' :m1_seq_roles_before '(called' :m1_seq_roles_called_before ') ->' :m1_seq_roles_after '(called' :m1_seq_roles_called_after ')'
\echo 'INFO    public.users_user_id_seq        ' :m1_seq_users_before '(called' :m1_seq_users_called_before ') ->' :m1_seq_users_after '(called' :m1_seq_users_called_after ')'
\echo 'INFO    public.employees_employee_id_seq' :m1_seq_employees_before '(called' :m1_seq_employees_called_before ') ->' :m1_seq_employees_after '(called' :m1_seq_employees_called_after ')'
\echo 'INFO  sequence names match pg_get_serial_sequence() for roles.role_id, users.user_id, employees.employee_id:' :m1_seq_names_ok

SELECT CASE WHEN :m1t_failed = 0 AND :m1t_post_failed = 0
             AND :m1t_total = :m1t_expected_checks AND :m1t_post_total = :m1t_expected_post
            THEN 'true' ELSE 'false' END AS m1t_all_pass,
       pg_catalog.format('Runtime %s/%s, post-check %s/%s passed; critical isolation failures: %s; 3 items NOT TESTED',
                         :m1t_total - :m1t_failed, :m1t_total, :m1t_post_total - :m1t_post_failed, :m1t_post_total,
                         :m1t_critical_failed) AS m1t_summary
\gset

\echo ''
\echo '=== SUMMARY ==='
\echo :m1t_summary
\if :m1t_all_pass
\echo 'M1R RUNTIME RESULT: ALL EXECUTED CHECKS PASSED (with 3 documented NOT TESTED items). Now run action=revoke_tester.'
\else
\echo 'M1R RUNTIME RESULT: NOT PASSED - stop, run action=revoke_tester, and report this output.'
SELECT 1 / 0 AS m1t_stop;
\endif
