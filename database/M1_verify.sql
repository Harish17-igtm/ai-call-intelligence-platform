-- =============================================================================
-- M1_verify.sql  -  PROPOSED verification for security finding M-1   (rev. 2)
--
-- Finding M-1: public.auth_find_login_accounts(text, text) is SECURITY DEFINER,
-- but migration 012 does not set its owner. RLS is ENABLED and FORCED on users,
-- organizations and employees, so the lookup only works if the function OWNER is
-- a superuser or has BYPASSRLS. Otherwise it silently returns zero rows.
--
-- STATUS: proposed, NOT executed. Run it only manually, only after separate
-- approval, and only against the fresh scratch database ai_call_m1_scratch.
--
-- Safety properties:
--   * Strict database-name guard (ai_call_intelligence and
--     ai_call_intelligence_migration_test2 are always refused).
--   * Parts A and B are read-only catalog queries.
--   * Parts C-E create fabricated fixtures inside ONE transaction that always
--     ends in ROLLBACK (and is rolled back automatically if anything fails).
--   * No COMMIT, no roles, no grants, no ownership or policy changes.
--   * Password hashes are never selected for output: they are compared inside
--     SQL and only Boolean results are shown.
--   * No credentials anywhere in this file.
--
-- CLUSTER-WIDE NOTE: a fresh database does NOT isolate PostgreSQL roles. Roles
-- are cluster-wide. Applying migration 012 to ai_call_m1_scratch runs
-- CREATE ROLE ai_call_app NOLOGIN / CREATE ROLE ai_call_platform NOLOGIN only if
-- they do not exist yet (012 lines 310-344); if they exist (for example from the
-- earlier scratch database on the same server) 012 reuses them after checking
-- they are not LOGIN, SUPERUSER or BYPASSRLS. 012 does not ALTER, DROP or grant
-- membership in any role. All other GRANTs in 012 are on database objects and
-- stay inside ai_call_m1_scratch. This script itself changes no role.
--
-- Run (psql 10 or later), as the superuser that applied migrations 001-014:
--   psql -X -v ON_ERROR_STOP=1 -d ai_call_m1_scratch -f database/M1_verify.sql
--
-- Exit code 0 = every check passed. Exit code 3 = a guard stopped the run, a
-- statement failed, or at least one check failed (see FAIL lines and VERDICT).
--
-- Expected check counts: Part A 18, Part B 31, Parts C-E 37, post-check 6.
-- =============================================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\pset footer off
\pset null '(null)'

-- -----------------------------------------------------------------------------
-- G. Guards
-- -----------------------------------------------------------------------------
DO $guard$
BEGIN
    IF current_database() IN ('ai_call_intelligence', 'ai_call_intelligence_migration_test2') THEN
        RAISE EXCEPTION 'M1 GUARD: refusing to run in protected database %', current_database();
    END IF;
    IF current_database() <> 'ai_call_m1_scratch' THEN
        RAISE EXCEPTION 'M1 GUARD: expected database ai_call_m1_scratch, connected to %', current_database();
    END IF;
    IF current_user <> session_user THEN
        RAISE EXCEPTION 'M1 GUARD: do not run under SET ROLE (current_user differs from session_user)';
    END IF;
    IF NOT COALESCE((SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user), FALSE) THEN
        RAISE EXCEPTION 'M1 GUARD: run as the superuser that applied migrations 001-014 (fixtures require it)';
    END IF;
    -- The regular expressions and LIKE escapes below assume standard string literals.
    IF pg_catalog.current_setting('standard_conforming_strings') <> 'on' THEN
        RAISE EXCEPTION 'M1 GUARD: standard_conforming_strings must be on';
    END IF;
    IF pg_catalog.to_regclass('public.users') IS NULL
       OR pg_catalog.to_regclass('public.employees') IS NULL
       OR pg_catalog.to_regclass('public.organizations') IS NULL
       OR pg_catalog.to_regclass('public.roles') IS NULL THEN
        RAISE EXCEPTION 'M1 GUARD: migrations 001-014 do not appear to be applied';
    END IF;
    -- Fresh database: none of the fabricated identifiers may already exist.
    IF EXISTS (SELECT 1 FROM public.organizations
               WHERE organization_id LIKE 'M1\_ORG\_%' OR organization_code IN ('M1A', 'M1B', 'M1C'))
       OR EXISTS (SELECT 1 FROM public.users WHERE email LIKE '%@m1.test')
       OR EXISTS (SELECT 1 FROM public.employees WHERE employee_code = 'M1-EMP-001')
       OR EXISTS (SELECT 1 FROM public.roles WHERE role_name LIKE 'M1 fixture%') THEN
        RAISE EXCEPTION 'M1 GUARD: fixture identifiers already exist; this is not a fresh scratch database';
    END IF;
END
$guard$;

\echo ''
\echo '=== CONNECTION (confirm this is the scratch database) ==='
SELECT current_database() AS database,
       session_user       AS runner,
       pg_catalog.inet_server_port() AS server_port,
       pg_catalog.current_setting('server_version') AS server_version;

-- -----------------------------------------------------------------------------
-- A. Function metadata (read-only)
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== PART A (detail): every function named auth_find_login_accounts ==='
SELECT n.nspname                                   AS schema,
       p.oid::pg_catalog.regprocedure              AS signature,
       pg_catalog.pg_get_userbyid(p.proowner)      AS owner,
       p.prosecdef                                 AS security_definer,
       p.provolatile                               AS volatility,
       l.lanname                                   AS language,
       p.proconfig                                 AS config,
       pg_catalog.pg_get_function_result(p.oid)    AS result_type,
       p.proacl                                    AS acl
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
JOIN pg_catalog.pg_language  l ON l.oid = p.prolang
WHERE p.proname = 'auth_find_login_accounts'
ORDER BY n.nspname;

\echo ''
\echo '=== PART A (detail): function definition (compare with migration 012 lines 250-293) ==='
SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition
FROM pg_catalog.pg_proc p
WHERE p.proname = 'auth_find_login_accounts';

WITH RECURSIVE
fn AS (
    SELECT p.oid, p.proowner, p.prosecdef, p.provolatile, p.proconfig, p.proacl, p.proretset,
           p.pronargdefaults, p.proallargtypes, p.proargmodes, p.proargnames, l.lanname,
           pg_catalog.regexp_replace(p.prosrc, '\s+', ' ', 'g') AS body
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_language l ON l.oid = p.prolang
    WHERE p.oid = pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)')
),
-- Argument and result columns read from the catalog by type OID, so the check
-- does not depend on how a PostgreSQL version renders type names. (Function
-- signatures never keep length modifiers, so VARCHAR(50) is stored as varchar.)
args AS (
    SELECT a.ord, a.typ, a.mode, a.name
    FROM fn, LATERAL pg_catalog.unnest(fn.proallargtypes, fn.proargmodes, fn.proargnames)
             WITH ORDINALITY AS a(typ, mode, name, ord)
),
in_args  AS (SELECT pg_catalog.row_number() OVER (ORDER BY ord) AS pos, name, typ FROM args WHERE mode = 'i'),
out_cols AS (SELECT pg_catalog.row_number() OVER (ORDER BY ord) AS pos, name, typ FROM args WHERE mode = 't'),
exp_in(pos, name, typ) AS (
    VALUES (1::bigint, 'p_login_identifier',  'pg_catalog.text'::pg_catalog.regtype::oid),
           (2::bigint, 'p_organization_code', 'pg_catalog.text'::pg_catalog.regtype::oid)
),
exp_out(pos, name, typ) AS (
    VALUES (1::bigint, 'user_id',             'pg_catalog.int8'::pg_catalog.regtype::oid),
           (2::bigint, 'organization_id',     'pg_catalog.varchar'::pg_catalog.regtype::oid),
           (3::bigint, 'organization_status', 'pg_catalog.varchar'::pg_catalog.regtype::oid),
           (4::bigint, 'role_code',           'pg_catalog.varchar'::pg_catalog.regtype::oid),
           (5::bigint, 'user_status',         'pg_catalog.varchar'::pg_catalog.regtype::oid),
           (6::bigint, 'password_hash',       'pg_catalog.varchar'::pg_catalog.regtype::oid)
),
own AS (
    SELECT r.oid, r.rolname, r.rolsuper, r.rolbypassrls, r.rolcanlogin, r.rolinherit
    FROM pg_catalog.pg_roles r
    WHERE r.oid = (SELECT proowner FROM fn)
),
app_members(member) AS (
    SELECT am.member FROM pg_catalog.pg_auth_members am
    WHERE am.roleid = pg_catalog.to_regrole('ai_call_app')
    UNION
    SELECT am.member FROM pg_catalog.pg_auth_members am
    JOIN app_members m ON am.roleid = m.member
),
acl AS (
    SELECT a.grantee, a.privilege_type
    FROM fn, LATERAL pg_catalog.aclexplode(fn.proacl) a
),
checks(id, kind, descr, ok, info) AS (
    VALUES
    ('A01', 'check', 'exactly one function named auth_find_login_accounts exists (any schema)',
        (SELECT count(*) FROM pg_catalog.pg_proc WHERE proname = 'auth_find_login_accounts') = 1, NULL::text),
    ('A02', 'check', 'it is public.auth_find_login_accounts(text, text), the name the backend calls',
        EXISTS (SELECT 1 FROM fn), NULL),
    ('A03', 'check', 'input arguments are exactly (p_login_identifier text, p_organization_code text) [by type OID]',
        EXISTS (SELECT 1 FROM fn)
        AND NOT EXISTS (SELECT 1 FROM exp_in e FULL JOIN in_args a ON a.pos = e.pos
                        WHERE a.pos IS NULL OR e.pos IS NULL
                           OR a.name IS DISTINCT FROM e.name OR a.typ IS DISTINCT FROM e.typ),
        (SELECT 'actual: ' || COALESCE(pg_catalog.string_agg(COALESCE(name, '?') || ' '
                    || pg_catalog.format_type(typ, NULL), ', ' ORDER BY pos), '(none)') FROM in_args)),
    ('A04', 'check', 'exactly one argument default (p_organization_code DEFAULT NULL)',
        (SELECT pronargdefaults = 1 FROM fn), NULL),
    ('A05', 'check', 'returns a set of exactly the 6 columns of migration 012, in order [by name and type OID]',
        (SELECT proretset FROM fn)
        AND NOT EXISTS (SELECT 1 FROM exp_out e FULL JOIN out_cols c ON c.pos = e.pos
                        WHERE c.pos IS NULL OR e.pos IS NULL
                           OR c.name IS DISTINCT FROM e.name OR c.typ IS DISTINCT FROM e.typ),
        (SELECT 'actual: ' || COALESCE(pg_catalog.string_agg(COALESCE(name, '?') || ' '
                    || pg_catalog.format_type(typ, NULL), ', ' ORDER BY pos), '(none)') FROM out_cols)),
    ('A06', 'check', 'LANGUAGE sql',
        (SELECT lanname = 'sql' FROM fn), NULL),
    ('A07', 'check', 'SECURITY DEFINER is enabled',
        (SELECT prosecdef FROM fn), NULL),
    ('A08', 'check', 'volatility is STABLE',
        (SELECT provolatile = 's' FROM fn), NULL),
    ('A09', 'check', 'configuration is exactly search_path = pg_catalog, public',
        (SELECT pg_catalog.cardinality(proconfig) = 1
                AND pg_catalog.translate(proconfig[1], ' "', '') = 'search_path=pg_catalog,public' FROM fn),
        (SELECT 'actual: ' || COALESCE(pg_catalog.array_to_string(proconfig, '; '), '(none)') FROM fn)),
    ('A10', 'check', 'body: schema-qualified joins, ORDER BY u.user_id LIMIT 5',
        (SELECT body LIKE '%FROM public.users u JOIN public.roles r ON r.role_id = u.role_id '
                          'LEFT JOIN public.organizations o ON o.organization_id = u.organization_id '
                          'LEFT JOIN public.employees e ON e.user_id = u.user_id%'
                AND body LIKE '%ORDER BY u.user_id LIMIT 5%' FROM fn), NULL),
    ('A11', 'check', 'body does not read or set tenant context',
        (SELECT pg_catalog.strpos(body, 'app_current_') = 0
                AND pg_catalog.strpos(body, 'set_config') = 0
                AND pg_catalog.strpos(body, 'current_setting') = 0 FROM fn), NULL),
    ('A12', 'check', 'explicit ACL present (a NULL ACL would mean the default PUBLIC EXECUTE)',
        (SELECT proacl IS NOT NULL FROM fn), NULL),
    ('A13', 'check', 'PUBLIC has no EXECUTE',
        (SELECT proacl IS NOT NULL FROM fn) AND NOT EXISTS (SELECT 1 FROM acl WHERE grantee = 0), NULL),
    ('A14', 'check', 'ai_call_app can EXECUTE',
        CASE WHEN pg_catalog.to_regrole('ai_call_app') IS NULL OR NOT EXISTS (SELECT 1 FROM fn) THEN FALSE
             ELSE pg_catalog.has_function_privilege('ai_call_app', (SELECT oid FROM fn), 'EXECUTE') END, NULL),
    ('A15', 'check', 'ai_call_platform cannot EXECUTE',
        CASE WHEN pg_catalog.to_regrole('ai_call_platform') IS NULL OR NOT EXISTS (SELECT 1 FROM fn) THEN FALSE
             ELSE NOT pg_catalog.has_function_privilege('ai_call_platform', (SELECT oid FROM fn), 'EXECUTE') END, NULL),
    ('A16', 'check', 'no EXECUTE grantee other than the owner and ai_call_app',
        EXISTS (SELECT 1 FROM fn)
        AND NOT EXISTS (SELECT 1 FROM acl
                        WHERE grantee <> (SELECT proowner FROM fn)
                          AND grantee IS DISTINCT FROM pg_catalog.to_regrole('ai_call_app')::oid),
        (SELECT pg_catalog.string_agg(CASE grantee WHEN 0 THEN 'PUBLIC'
                                      ELSE pg_catalog.pg_get_userbyid(grantee)::text END
                                      || '=' || privilege_type, ', ') FROM acl)),
    ('A17', 'check', 'owner identified and is not ai_call_app, ai_call_platform or a member of ai_call_app',
        EXISTS (SELECT 1 FROM own)
        AND (SELECT rolname NOT IN ('ai_call_app', 'ai_call_platform') FROM own)
        AND NOT EXISTS (SELECT 1 FROM app_members WHERE member = (SELECT oid FROM own)),
        (SELECT rolname::text FROM own)),
    ('A18', 'check', '[M-1] owner is a superuser or has BYPASSRLS',
        (SELECT rolsuper OR rolbypassrls FROM own),
        (SELECT format('rolsuper=%s rolbypassrls=%s', rolsuper, rolbypassrls) FROM own)),
    ('A90', 'info', 'owner attributes',
        TRUE,
        (SELECT format('owner=%s rolsuper=%s rolbypassrls=%s rolcanlogin=%s rolinherit=%s',
                       rolname, rolsuper, rolbypassrls, rolcanlogin, rolinherit) FROM own)),
    ('A91', 'info', 'schemas containing a function named auth_find_login_accounts',
        TRUE,
        (SELECT COALESCE(pg_catalog.string_agg(n.nspname::text, ', ' ORDER BY n.nspname), '(none)')
         FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
         WHERE p.proname = 'auth_find_login_accounts'))
)
SELECT count(*) FILTER (WHERE kind = 'check')                                              AS m1_a_total,
       count(*) FILTER (WHERE kind = 'check' AND NOT COALESCE(ok, FALSE))                  AS m1_a_failed,
       count(*) FILTER (WHERE kind = 'check' AND NOT COALESCE(ok, FALSE) AND id <> 'A18')  AS m1_a_other_failed,
       CASE WHEN COALESCE(bool_or(id = 'A18' AND COALESCE(ok, FALSE)), FALSE)
            THEN 'true' ELSE 'false' END                                                    AS m1_owner_bypass,
       pg_catalog.string_agg(
           format('%s  %s  %s%s',
                  CASE WHEN kind = 'info' THEN 'INFO' WHEN COALESCE(ok, FALSE) THEN 'PASS' ELSE 'FAIL' END,
                  id, descr, CASE WHEN info IS NULL THEN '' ELSE ': ' || info END),
           E'\n' ORDER BY id)                                                               AS m1_a_report
FROM checks
\gset

\echo ''
\echo '=== PART A: function metadata ==='
\echo :m1_a_report

-- -----------------------------------------------------------------------------
-- B. RLS, roles and privileges (read-only)
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== PART B (detail): RLS flags ==='
SELECT c.relname, pg_catalog.pg_get_userbyid(c.relowner) AS table_owner,
       c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname IN ('users', 'organizations', 'employees', 'roles')
ORDER BY c.relname;

\echo ''
\echo '=== PART B (detail): policies ==='
SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_catalog.pg_policies
WHERE schemaname = 'public' AND tablename IN ('users', 'organizations', 'employees')
ORDER BY tablename, policyname;

\echo ''
\echo '=== PART B (detail): group roles ==='
SELECT rolname, rolsuper, rolbypassrls, rolcanlogin, rolinherit
FROM pg_catalog.pg_roles
WHERE rolname IN ('ai_call_app', 'ai_call_platform')
ORDER BY rolname;

WITH RECURSIVE
fn AS (
    SELECT p.oid, p.proowner FROM pg_catalog.pg_proc p
    WHERE p.oid = pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)')
),
app_members(member) AS (
    SELECT am.member FROM pg_catalog.pg_auth_members am
    WHERE am.roleid = pg_catalog.to_regrole('ai_call_app')
    UNION
    SELECT am.member FROM pg_catalog.pg_auth_members am
    JOIN app_members m ON am.roleid = m.member
),
tbl AS (
    SELECT c.relname::text AS relname, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND c.relname IN ('users', 'organizations', 'employees', 'roles')
),
-- Policies straight from pg_policy (not the pg_policies view): permissive flag,
-- command ('*' = ALL), roles ({0} = PUBLIC) and both expressions.
pol AS (
    SELECT c.relname::text AS tablename, p.oid AS policy_oid, p.polname::text AS policyname,
           p.polpermissive, p.polcmd, p.polroles,
           pg_catalog.pg_get_expr(p.polqual, p.polrelid)      AS using_expr,
           pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c     ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN ('users', 'organizations', 'employees')
),
-- Accepted renderings of "organization_id = app_current_organization_id()" after
-- removing whitespace: optional redundant parentheses, the implicit
-- varchar->text cast, and an optional public. prefix. The pattern is anchored,
-- so any additional condition (AND / OR / other column / other function) fails.
consts AS (
    SELECT '^\(*\(?organization_id\)?(::text)?=(public\.)?app_current_organization_id\(\)\)*$'::text AS expr_re,
           pg_catalog.to_regprocedure('public.app_current_organization_id()')::oid               AS ctx_fn
),
exp_pol(tablename, policyname, kind, permissive) AS (
    SELECT t, t || '_tenant_guard',  'guard',  FALSE FROM pg_catalog.unnest(ARRAY['employees', 'organizations', 'users']) AS t
    UNION ALL
    SELECT t, t || '_tenant_access', 'access', TRUE  FROM pg_catalog.unnest(ARRAY['employees', 'organizations', 'users']) AS t
),
pol_eval AS (
    SELECT e.tablename, e.policyname, e.kind, e.permissive AS exp_permissive,
           p.policy_oid IS NOT NULL AS found, p.polpermissive, p.polcmd, p.polroles, p.using_expr, p.check_expr,
           COALESCE(pg_catalog.regexp_replace(p.using_expr, '\s', '', 'g') ~ (SELECT expr_re FROM consts), FALSE) AS using_ok,
           COALESCE(pg_catalog.regexp_replace(p.check_expr, '\s', '', 'g') ~ (SELECT expr_re FROM consts), FALSE) AS check_ok,
           EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                   WHERE d.classid    = 'pg_catalog.pg_policy'::pg_catalog.regclass
                     AND d.objid      = p.policy_oid
                     AND d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass
                     AND d.refobjid   = (SELECT ctx_fn FROM consts))                                        AS dep_ok
    FROM exp_pol e
    LEFT JOIN pol p ON p.tablename = e.tablename AND p.policyname = e.policyname
),
pol_checks AS (
    SELECT *,
           COALESCE(found AND polpermissive = exp_permissive AND polcmd = '*' AND polroles = '{0}'::oid[]
                    AND using_ok AND check_ok AND dep_ok, FALSE) AS all_ok
    FROM pol_eval
),
-- Every column auth_find_login_accounts reads (migration 012 lines 267-290).
needed(tbl, col) AS (
    VALUES ('employees', 'employee_code'), ('employees', 'user_id'),
           ('organizations', 'organization_code'), ('organizations', 'organization_id'), ('organizations', 'status'),
           ('roles', 'role_code'), ('roles', 'role_id'),
           ('users', 'email'), ('users', 'organization_id'), ('users', 'password_hash'),
           ('users', 'role_id'), ('users', 'status'), ('users', 'user_id')
),
colpriv AS (
    SELECT tbl, col,
           CASE WHEN (SELECT proowner FROM fn) IS NULL THEN NULL
                ELSE pg_catalog.has_column_privilege((SELECT proowner FROM fn), 'public.' || tbl, col, 'SELECT') END AS ok
    FROM needed
),
checks(id, kind, descr, ok, info) AS (
    SELECT 'B01-' || t, 'check', format('RLS enabled AND forced on %s', t),
           (SELECT relrowsecurity AND relforcerowsecurity FROM tbl WHERE relname = t), NULL::text
    FROM pg_catalog.unnest(ARRAY['employees', 'organizations', 'users']) AS t
    UNION ALL
    SELECT 'B02-roles', 'check', 'RLS not enabled on roles (global reference data, per 012 lines 64-65)',
           (SELECT NOT relrowsecurity FROM tbl WHERE relname = 'roles'), NULL
    UNION ALL
    SELECT 'B03-' || tablename || '-' || kind, 'check',
           format('policy %s: %s, FOR ALL, TO PUBLIC, USING and WITH CHECK organization_id = app_current_organization_id() '
                  '(and depends on that function)',
                  policyname, CASE WHEN exp_permissive THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END),
           all_ok,
           CASE WHEN all_ok THEN NULL
                ELSE format('actual: found=%s permissive=%s cmd=%s roles=%s using=[%s] with_check=[%s] depends_on_function=%s',
                            found, polpermissive, polcmd, polroles, using_expr, check_expr, dep_ok) END
    FROM pol_checks
    UNION ALL
    SELECT 'B03-' || t || '-count', 'check', format('%s has exactly 2 policies (no extra policy)', t),
           (SELECT count(*) = 2 FROM pol WHERE tablename = t),
           (SELECT 'actual: ' || COALESCE(pg_catalog.string_agg(policyname, ', ' ORDER BY policyname), '(none)')
            FROM pol WHERE tablename = t)
    FROM pg_catalog.unnest(ARRAY['employees', 'organizations', 'users']) AS t
    UNION ALL
    SELECT 'B04', 'check', 'ai_call_app exists and is NOLOGIN, not superuser, not BYPASSRLS',
           (SELECT NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
            FROM pg_catalog.pg_roles WHERE rolname = 'ai_call_app'), NULL
    UNION ALL
    SELECT 'B05', 'check', 'ai_call_platform exists and is NOLOGIN, not superuser, not BYPASSRLS',
           (SELECT NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
            FROM pg_catalog.pg_roles WHERE rolname = 'ai_call_platform'), NULL
    UNION ALL
    SELECT 'B06', 'check', 'no direct or indirect member of ai_call_app is superuser or BYPASSRLS',
           pg_catalog.to_regrole('ai_call_app') IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM app_members m JOIN pg_catalog.pg_roles r ON r.oid = m.member
                           WHERE r.rolsuper OR r.rolbypassrls),
           (SELECT COALESCE(pg_catalog.string_agg(
                       format('%s(login=%s super=%s bypassrls=%s)', r.rolname, r.rolcanlogin, r.rolsuper, r.rolbypassrls),
                       ', ' ORDER BY r.rolname), '(no members)')
            FROM app_members m JOIN pg_catalog.pg_roles r ON r.oid = m.member)
    UNION ALL
    SELECT 'B07', 'check', 'ai_call_app is not a member of ai_call_platform',
           CASE WHEN pg_catalog.to_regrole('ai_call_app') IS NULL OR pg_catalog.to_regrole('ai_call_platform') IS NULL
                THEN FALSE
                ELSE NOT pg_catalog.pg_has_role('ai_call_app', 'ai_call_platform', 'MEMBER') END, NULL
    UNION ALL
    SELECT 'B08', 'check', 'function owner has USAGE on schema public',
           CASE WHEN (SELECT proowner FROM fn) IS NULL THEN FALSE
                ELSE pg_catalog.has_schema_privilege((SELECT proowner FROM fn), 'public', 'USAGE') END, NULL
    UNION ALL
    SELECT 'B09-' || tbl || '.' || col, 'check',
           format('function owner can SELECT column %s.%s (table-level or column-level grant)', tbl, col),
           ok, NULL
    FROM colpriv
    UNION ALL
    SELECT 'B10-' || t, 'info', format('function owner table-level SELECT on %s', t), TRUE,
           CASE WHEN (SELECT proowner FROM fn) IS NULL THEN 'owner unknown'
                WHEN pg_catalog.has_table_privilege((SELECT proowner FROM fn), 'public.' || t, 'SELECT') THEN 'yes'
                ELSE 'no (column-level grants must then cover every referenced column, see B09)' END
    FROM pg_catalog.unnest(ARRAY['employees', 'organizations', 'roles', 'users']) AS t
    UNION ALL
    SELECT 'B11', 'info', 'referenced columns the function owner cannot SELECT', TRUE,
           (SELECT COALESCE(pg_catalog.string_agg(tbl || '.' || col, ', ' ORDER BY tbl, col), 'none')
            FROM colpriv WHERE NOT COALESCE(ok, FALSE))
    UNION ALL
    SELECT 'B12', 'info', 'PUBLIC may CREATE in schema public', TRUE,
           CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n, LATERAL pg_catalog.aclexplode(n.nspacl) a
                             WHERE n.nspname = 'public' AND a.grantee = 0 AND a.privilege_type = 'CREATE')
                THEN 'YES - review (mitigated: all relations in the function are schema-qualified and search_path is pinned)'
                ELSE 'no' END
    UNION ALL
    SELECT 'B13', 'info', 'schema public owner', TRUE,
           (SELECT pg_catalog.pg_get_userbyid(nspowner)::text FROM pg_catalog.pg_namespace WHERE nspname = 'public')
)
SELECT count(*) FILTER (WHERE kind = 'check')                              AS m1_b_total,
       count(*) FILTER (WHERE kind = 'check' AND NOT COALESCE(ok, FALSE))  AS m1_b_failed,
       pg_catalog.string_agg(
           format('%s  %s  %s%s',
                  CASE WHEN kind = 'info' THEN 'INFO' WHEN COALESCE(ok, FALSE) THEN 'PASS' ELSE 'FAIL' END,
                  id, descr, CASE WHEN info IS NULL THEN '' ELSE ': ' || info END),
           E'\n' ORDER BY id)                                               AS m1_b_report
FROM checks
\gset

\echo ''
\echo '=== PART B: RLS, roles and privileges ==='
\echo :m1_b_report

-- -----------------------------------------------------------------------------
-- C-E. Runtime behaviour with fabricated fixtures (ONE transaction, ROLLBACK)
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== PARTS C-E: creating fabricated fixtures inside a transaction (will be rolled back) ==='
BEGIN;

-- Fixtures are inserted by the migration superuser (superusers are not subject
-- to RLS; creating a SUPER_ADMIN row also requires a superuser or platform
-- member because of trg_users_enforce_role_rules). Fabricated values only.
--
-- roles (migration 002): role_code is UNIQUE and non-blank, role_name is
-- non-blank (not unique). The codes must be exactly 'SUPER_ADMIN' and
-- 'EMPLOYEE' (the users trigger keys on 'SUPER_ADMIN'). If a role code already
-- exists (seeded), that row is reused UNCHANGED (ON CONFLICT DO NOTHING); only
-- rows inserted here carry the distinct fixture names, and ROLLBACK removes them.
INSERT INTO public.roles (role_code, role_name)
VALUES ('SUPER_ADMIN', 'M1 fixture SUPER_ADMIN'),
       ('EMPLOYEE',    'M1 fixture EMPLOYEE')
ON CONFLICT (role_code) DO NOTHING;

INSERT INTO public.organizations (organization_id, company_name, organization_code, status)
VALUES ('M1_ORG_A', 'M1 Fixture Org A', 'M1A', 'active'),
       ('M1_ORG_B', 'M1 Fixture Org B', 'M1B', 'active'),
       ('M1_ORG_C', 'M1 Fixture Org C', 'M1C', 'suspended');

-- users.email must already be lower-case and trimmed (chk_users_email_normalized).
-- SUPER_ADMIN must have organization_id NULL; every other role must have one.
-- Emails are unique per organization (and per platform), so the same email in
-- org A and org B is allowed.
INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT v.org, r.role_id, v.full_name, v.email, 'M1-FIXTURE-HASH-' || v.tag, v.status
FROM (VALUES
        ('M1_ORG_A', 'EMPLOYEE',    'M1 Shared A',    'shared@m1.test',    'A1', 'active'),
        ('M1_ORG_B', 'EMPLOYEE',    'M1 Shared B',    'shared@m1.test',    'B1', 'active'),
        ('M1_ORG_A', 'EMPLOYEE',    'M1 Only A',      'only-a@m1.test',    'A2', 'active'),
        ('M1_ORG_A', 'EMPLOYEE',    'M1 Inactive A',  'inactive@m1.test',  'A3', 'inactive'),
        ('M1_ORG_A', 'EMPLOYEE',    'M1 Suspended A', 'suspended@m1.test', 'A4', 'suspended'),
        ('M1_ORG_B', 'EMPLOYEE',    'M1 Other B',     'other-b@m1.test',   'B2', 'active'),
        ('M1_ORG_C', 'EMPLOYEE',    'M1 Org C User',  'org-c@m1.test',     'C1', 'active'),
        (NULL,       'SUPER_ADMIN', 'M1 Platform',    'platform@m1.test',  'P1', 'active')
     ) AS v(org, role_code, full_name, email, tag, status)
JOIN public.roles r ON r.role_code = v.role_code;

-- The employee must be in the same organization as its user (fk_employees_user_same_org).
INSERT INTO public.employees (organization_id, user_id, employee_code, full_name)
SELECT 'M1_ORG_A', u.user_id, 'M1-EMP-001', 'M1 Only A'
FROM public.users u
WHERE u.email = 'only-a@m1.test';

-- Fixture user ids (psql variables; read as superuser before the role switch).
-- If any id were missing, the later substitution would produce invalid SQL and
-- psql would stop (exit 3) inside the transaction, which is then rolled back.
SELECT (SELECT user_id FROM public.users WHERE email = 'shared@m1.test' AND organization_id = 'M1_ORG_A') AS m1_uid_shared_a,
       (SELECT user_id FROM public.users WHERE email = 'shared@m1.test' AND organization_id = 'M1_ORG_B') AS m1_uid_shared_b,
       (SELECT user_id FROM public.users WHERE email = 'only-a@m1.test')    AS m1_uid_only_a,
       (SELECT user_id FROM public.users WHERE email = 'inactive@m1.test')  AS m1_uid_inactive,
       (SELECT user_id FROM public.users WHERE email = 'suspended@m1.test') AS m1_uid_suspended,
       (SELECT user_id FROM public.users WHERE email = 'other-b@m1.test')   AS m1_uid_other_b,
       (SELECT user_id FROM public.users WHERE email = 'org-c@m1.test')     AS m1_uid_org_c,
       (SELECT user_id FROM public.users WHERE email = 'platform@m1.test')  AS m1_uid_platform,
       (SELECT count(*) FROM public.users WHERE email LIKE '%@m1.test')     AS m1_fixture_users,
       (SELECT count(*) FROM public.roles WHERE role_name LIKE 'M1 fixture%') AS m1_fixture_roles_inserted
\gset

\echo 'Fixture users inserted:' :m1_fixture_users '(expected 8); fixture role rows inserted:' :m1_fixture_roles_inserted '(0-2; 0 means seeded roles were reused unchanged)'

-- Tenant context: explicitly cleared, TRANSACTION-LOCAL (third argument true).
SELECT pg_catalog.set_config('app.current_organization_id', '', true) AS m1_cleared_org,
       pg_catalog.set_config('app.current_user_id', '', true)         AS m1_cleared_user
\gset

-- Verify both settings are empty BEFORE switching role.
SELECT CASE WHEN COALESCE(pg_catalog.current_setting('app.current_organization_id', true), '') = ''
             AND COALESCE(pg_catalog.current_setting('app.current_user_id', true), '') = ''
            THEN 'true' ELSE 'false' END AS m1_c00_ok,
       CASE WHEN public.app_current_organization_id() IS NULL AND public.app_current_user_id() IS NULL
            THEN 'true' ELSE 'false' END AS m1_c01_ok
\gset

-- Tenant application role for the rest of this transaction only.
SET LOCAL ROLE ai_call_app;

-- Direct table reads as ai_call_app without tenant context. Each read runs in
-- its own PL/pgSQL exception block, so a permission-denied error is recorded as
-- an outcome instead of aborting the fixture transaction. Outcomes are stored in
-- TRANSACTION-LOCAL custom settings m1.direct_<table> ('rows=<n>' or 'denied')
-- and disappear at ROLLBACK. Any other error still stops the script.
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
        PERFORM pg_catalog.set_config('m1.direct_' || t, outcome, true);
    END LOOP;
END
$direct$;

WITH
expected_hash(user_id, password_hash) AS (
    VALUES (:m1_uid_shared_a::bigint,  'M1-FIXTURE-HASH-A1'),
           (:m1_uid_shared_b::bigint,  'M1-FIXTURE-HASH-B1'),
           (:m1_uid_only_a::bigint,    'M1-FIXTURE-HASH-A2'),
           (:m1_uid_inactive::bigint,  'M1-FIXTURE-HASH-A3'),
           (:m1_uid_suspended::bigint, 'M1-FIXTURE-HASH-A4'),
           (:m1_uid_other_b::bigint,   'M1-FIXTURE-HASH-B2'),
           (:m1_uid_org_c::bigint,     'M1-FIXTURE-HASH-C1'),
           (:m1_uid_platform::bigint,  'M1-FIXTURE-HASH-P1')
),
direct(tbl, outcome) AS (
    VALUES ('users',         COALESCE(pg_catalog.current_setting('m1.direct_users', true), 'not run')),
           ('employees',     COALESCE(pg_catalog.current_setting('m1.direct_employees', true), 'not run')),
           ('organizations', COALESCE(pg_catalog.current_setting('m1.direct_organizations', true), 'not run'))
),
only_a      AS (SELECT * FROM public.auth_find_login_accounts('only-a@m1.test', NULL)),
emp_code    AS (SELECT * FROM public.auth_find_login_accounts('  m1-emp-001 ', NULL)),
email_ci    AS (SELECT * FROM public.auth_find_login_accounts('  ONLY-A@M1.TEST ', NULL)),
shared_all  AS (SELECT * FROM public.auth_find_login_accounts('shared@m1.test', NULL)),
shared_a    AS (SELECT * FROM public.auth_find_login_accounts('shared@m1.test', 'M1A')),
shared_b    AS (SELECT * FROM public.auth_find_login_accounts('shared@m1.test', ' M1B ')),
shared_lc   AS (SELECT * FROM public.auth_find_login_accounts('shared@m1.test', 'm1a')),
platform_n  AS (SELECT * FROM public.auth_find_login_accounts('platform@m1.test', NULL)),
platform_a  AS (SELECT * FROM public.auth_find_login_accounts('platform@m1.test', 'M1A')),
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
    SELECT 'only_a' AS src, * FROM only_a      UNION ALL SELECT 'emp_code', * FROM emp_code
    UNION ALL SELECT 'email_ci', * FROM email_ci    UNION ALL SELECT 'shared_all', * FROM shared_all
    UNION ALL SELECT 'shared_a', * FROM shared_a    UNION ALL SELECT 'shared_b', * FROM shared_b
    UNION ALL SELECT 'shared_lc', * FROM shared_lc  UNION ALL SELECT 'platform_n', * FROM platform_n
    UNION ALL SELECT 'platform_a', * FROM platform_a UNION ALL SELECT 'inactive', * FROM inactive
    UNION ALL SELECT 'suspended', * FROM suspended  UNION ALL SELECT 'org_c', * FROM org_c
    UNION ALL SELECT 'unknown', * FROM unknown      UNION ALL SELECT 'wrong_org', * FROM wrong_org
    UNION ALL SELECT 'no_org', * FROM no_org        UNION ALL SELECT 'blank_empty', * FROM blank_empty
    UNION ALL SELECT 'blank_space', * FROM blank_space UNION ALL SELECT 'blank_null', * FROM blank_null
),
checks(id, cls, descr, ok) AS (
    VALUES
    -- context: tenant context really is absent and the role really is ai_call_app
    ('C00', 'context', 'app.current_organization_id and app.current_user_id are empty after transaction-local clear',
        :'m1_c00_ok'::boolean),
    ('C01', 'context', 'app_current_organization_id() and app_current_user_id() return NULL before the role switch',
        :'m1_c01_ok'::boolean),
    ('C02', 'context', 'current_user is ai_call_app; session_user is the superuser runner',
        current_user = 'ai_call_app' AND session_user <> 'ai_call_app'
        AND COALESCE((SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = session_user), FALSE)),
    ('C03', 'context', 'tenant context still empty under ai_call_app',
        COALESCE(pg_catalog.current_setting('app.current_organization_id', true), '') = ''
        AND COALESCE(pg_catalog.current_setting('app.current_user_id', true), '') = ''
        AND public.app_current_organization_id() IS NULL AND public.app_current_user_id() IS NULL),
    -- lookup: needs the owner to bypass RLS (these FAIL in the M-1 failure mode)
    ('C10', 'lookup', '[M-1] email lookup without tenant context returns exactly the fabricated account',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_only_a) FROM only_a)),
    ('C11', 'lookup', 'returned password hash equals the fabricated hash (Boolean comparison only)',
        (SELECT count(*) = 1 AND bool_and(password_hash = 'M1-FIXTURE-HASH-A2') FROM only_a)),
    ('C12', 'lookup', 'returned fields: organization M1_ORG_A, organization active, role EMPLOYEE, user active',
        (SELECT count(*) = 1 AND bool_and(organization_id = 'M1_ORG_A' AND organization_status = 'active'
                                           AND role_code = 'EMPLOYEE' AND user_status = 'active') FROM only_a)),
    ('C13', 'lookup', 'employee-code lookup (case and surrounding spaces ignored) returns the same account',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_only_a) FROM emp_code)),
    ('C14', 'lookup', 'email lookup ignores case and surrounding spaces',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_only_a) FROM email_ci)),
    ('D10', 'lookup', 'same email in two organizations, no organization code: both accounts (A and B)',
        (SELECT count(*) = 2
                AND bool_or(user_id = :m1_uid_shared_a AND organization_id = 'M1_ORG_A')
                AND bool_or(user_id = :m1_uid_shared_b AND organization_id = 'M1_ORG_B') FROM shared_all)),
    ('D11', 'lookup', 'same email with organization code M1A: only the org A account',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_shared_a) FROM shared_a)),
    ('D12', 'lookup', 'same email with organization code '' M1B '' (trimmed by the function): only the org B account',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_shared_b) FROM shared_b)),
    ('E10', 'lookup', 'SUPER_ADMIN without organization code: returned, organization NULL, role SUPER_ADMIN',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_platform AND organization_id IS NULL
                                           AND organization_status IS NULL AND role_code = 'SUPER_ADMIN') FROM platform_n)),
    ('E11', 'lookup', 'inactive user is returned with user_status inactive (not hidden)',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_inactive AND user_status = 'inactive') FROM inactive)),
    ('E12', 'lookup', 'suspended user is returned with user_status suspended (not hidden)',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_suspended AND user_status = 'suspended') FROM suspended)),
    ('E13', 'lookup', 'user of a suspended organization is returned with organization_status suspended',
        (SELECT count(*) = 1 AND bool_and(user_id = :m1_uid_org_c AND organization_status = 'suspended'
                                           AND user_status = 'active') FROM org_c)),
    -- zero-row: expected to return nothing (pass in every configuration)
    ('D20', 'zero-row', 'organization code is case-sensitive: m1a returns 0 rows',
        (SELECT count(*) = 0 FROM shared_lc)),
    ('E20', 'zero-row', 'unknown identifier returns 0 rows',
        (SELECT count(*) = 0 FROM unknown)),
    ('E22', 'zero-row', 'non-existent organization code returns 0 rows',
        (SELECT count(*) = 0 FROM no_org)),
    ('E24', 'zero-row', 'empty identifier returns 0 rows',
        (SELECT count(*) = 0 FROM blank_empty)),
    ('E25', 'zero-row', 'blank (spaces only) identifier returns 0 rows',
        (SELECT count(*) = 0 FROM blank_space)),
    ('E26', 'zero-row', 'NULL identifier returns 0 rows',
        (SELECT count(*) = 0 FROM blank_null)),
    -- privilege: table grants to ai_call_app as written in migration 012
    ('G01', 'privilege', 'ai_call_app holds SELECT on public.users (012 line 362)',
        pg_catalog.has_table_privilege('ai_call_app', 'public.users', 'SELECT')),
    ('G02', 'privilege', 'ai_call_app holds SELECT on public.employees (012 line 362)',
        pg_catalog.has_table_privilege('ai_call_app', 'public.employees', 'SELECT')),
    ('G03', 'privilege', 'ai_call_app holds SELECT on public.organizations (012 line 357)',
        pg_catalog.has_table_privilege('ai_call_app', 'public.organizations', 'SELECT')),
    -- isolation: no unrelated data (a FAIL here is CRITICAL)
    ('I01', 'isolation', 'only-a lookups (email, employee code, case/trim) return no other account',
        NOT EXISTS (SELECT 1 FROM all_rows WHERE src IN ('only_a', 'emp_code', 'email_ci')
                                             AND user_id <> :m1_uid_only_a)),
    ('I02', 'isolation', 'shared-email lookups return only the two shared accounts, each org code only its own',
        NOT EXISTS (SELECT 1 FROM shared_all WHERE user_id NOT IN (:m1_uid_shared_a, :m1_uid_shared_b))
        AND NOT EXISTS (SELECT 1 FROM shared_a WHERE user_id <> :m1_uid_shared_a)
        AND NOT EXISTS (SELECT 1 FROM shared_b WHERE user_id <> :m1_uid_shared_b)),
    ('I03', 'isolation', 'every returned row is a known fixture account carrying its own hash (compared, never shown)',
        NOT EXISTS (SELECT 1 FROM all_rows r LEFT JOIN expected_hash e ON e.user_id = r.user_id
                    WHERE e.user_id IS NULL OR r.password_hash IS DISTINCT FROM e.password_hash)),
    ('I04', 'isolation', format('direct read of public.users as ai_call_app without context exposes no row (outcome: %s)',
                                (SELECT outcome FROM direct WHERE tbl = 'users')),
        (SELECT outcome IN ('rows=0', 'denied') FROM direct WHERE tbl = 'users')),
    ('I05', 'isolation', format('direct read of public.employees as ai_call_app without context exposes no row (outcome: %s)',
                                (SELECT outcome FROM direct WHERE tbl = 'employees')),
        (SELECT outcome IN ('rows=0', 'denied') FROM direct WHERE tbl = 'employees')),
    ('I06', 'isolation', format('direct read of public.organizations as ai_call_app without context exposes no row (outcome: %s)',
                                (SELECT outcome FROM direct WHERE tbl = 'organizations')),
        (SELECT outcome IN ('rows=0', 'denied') FROM direct WHERE tbl = 'organizations')),
    ('I07', 'isolation', 'unrelated accounts (other-b, org-c) never appear in other lookups',
        NOT EXISTS (SELECT 1 FROM all_rows WHERE user_id = :m1_uid_other_b)
        AND NOT EXISTS (SELECT 1 FROM all_rows WHERE src <> 'org_c' AND user_id = :m1_uid_org_c)),
    ('I08', 'isolation', 'wrong organization code (M1B for an org A account) returns 0 rows',
        (SELECT count(*) = 0 FROM wrong_org)),
    ('I09', 'isolation', 'SUPER_ADMIN is excluded when an organization code is given',
        (SELECT count(*) = 0 FROM platform_a)),
    -- rls: the rows were hidden by RLS itself (query allowed, 0 rows), not by a privilege error
    ('R04', 'rls', format('RLS hid every public.users row from an allowed SELECT (outcome: %s)',
                          (SELECT outcome FROM direct WHERE tbl = 'users')),
        (SELECT outcome = 'rows=0' FROM direct WHERE tbl = 'users')),
    ('R05', 'rls', format('RLS hid every public.employees row from an allowed SELECT (outcome: %s)',
                          (SELECT outcome FROM direct WHERE tbl = 'employees')),
        (SELECT outcome = 'rows=0' FROM direct WHERE tbl = 'employees')),
    ('R06', 'rls', format('RLS hid every public.organizations row from an allowed SELECT (outcome: %s)',
                          (SELECT outcome FROM direct WHERE tbl = 'organizations')),
        (SELECT outcome = 'rows=0' FROM direct WHERE tbl = 'organizations'))
)
SELECT count(*)                                                             AS m1_ce_total,
       count(*) FILTER (WHERE NOT COALESCE(ok, FALSE))                      AS m1_ce_failed,
       count(*) FILTER (WHERE cls = 'context'   AND NOT COALESCE(ok, FALSE)) AS m1_ce_ctx_failed,
       count(*) FILTER (WHERE cls = 'lookup')                                AS m1_ce_lookup_total,
       count(*) FILTER (WHERE cls = 'lookup'    AND NOT COALESCE(ok, FALSE)) AS m1_ce_lookup_failed,
       count(*) FILTER (WHERE cls = 'zero-row'  AND NOT COALESCE(ok, FALSE)) AS m1_ce_zero_failed,
       count(*) FILTER (WHERE cls = 'privilege' AND NOT COALESCE(ok, FALSE)) AS m1_ce_priv_failed,
       count(*) FILTER (WHERE cls = 'isolation' AND NOT COALESCE(ok, FALSE)) AS m1_ce_iso_failed,
       count(*) FILTER (WHERE cls = 'rls'       AND NOT COALESCE(ok, FALSE)) AS m1_ce_rls_failed,
       pg_catalog.string_agg(
           format('%s  %s  [%s]  %s', CASE WHEN COALESCE(ok, FALSE) THEN 'PASS' ELSE 'FAIL' END, id, cls, descr),
           E'\n' ORDER BY id)                                                AS m1_ce_report
FROM checks
\gset

RESET ROLE;
ROLLBACK;

\echo ''
\echo '=== PARTS C-E: runtime behaviour (fixtures already rolled back) ==='
\echo :m1_ce_report

-- -----------------------------------------------------------------------------
-- Post-check: nothing persisted (run as the superuser, sees every row)
-- -----------------------------------------------------------------------------
WITH checks(id, descr, ok) AS (
    VALUES
    ('P01', 'no fixture organizations remain',
        (SELECT count(*) = 0 FROM public.organizations
         WHERE organization_id LIKE 'M1\_ORG\_%' OR organization_code IN ('M1A', 'M1B', 'M1C'))),
    ('P02', 'no fixture users remain',
        (SELECT count(*) = 0 FROM public.users WHERE email LIKE '%@m1.test')),
    ('P03', 'no fixture employees remain',
        (SELECT count(*) = 0 FROM public.employees WHERE employee_code = 'M1-EMP-001')),
    ('P04', 'no fixture role rows remain (M1 fixture SUPER_ADMIN / M1 fixture EMPLOYEE)',
        (SELECT count(*) = 0 FROM public.roles WHERE role_name LIKE 'M1 fixture%')),
    ('P05', 'role switch ended (current_user = session_user)',
        current_user = session_user),
    ('P06', 'tenant settings and m1.direct_* outcomes are empty again in the session',
        COALESCE(pg_catalog.current_setting('app.current_organization_id', true), '') = ''
        AND COALESCE(pg_catalog.current_setting('app.current_user_id', true), '') = ''
        AND COALESCE(pg_catalog.current_setting('m1.direct_users', true), '') = ''
        AND COALESCE(pg_catalog.current_setting('m1.direct_employees', true), '') = ''
        AND COALESCE(pg_catalog.current_setting('m1.direct_organizations', true), '') = '')
)
SELECT count(*)                                          AS m1_post_total,
       count(*) FILTER (WHERE NOT COALESCE(ok, FALSE))   AS m1_post_failed,
       pg_catalog.string_agg(
           format('%s  %s  %s', CASE WHEN COALESCE(ok, FALSE) THEN 'PASS' ELSE 'FAIL' END, id, descr),
           E'\n' ORDER BY id)                            AS m1_post_report
FROM checks
\gset

\echo ''
\echo '=== POST-CHECK: nothing persisted ==='
\echo :m1_post_report

-- -----------------------------------------------------------------------------
-- Verdict
-- -----------------------------------------------------------------------------
SELECT CASE
         WHEN :m1_ce_iso_failed > 0
           THEN 'CRITICAL: the lookup or a direct read returned unrelated data. Stop login integration.'
         WHEN :m1_post_failed > 0
           THEN 'STOP AND INVESTIGATE: fixture data or session state remained after ROLLBACK.'
         WHEN NOT (:m1_a_total = 18 AND :m1_b_total = 31 AND :m1_ce_total = 37 AND :m1_post_total = 6)
           THEN 'STOP AND INVESTIGATE: unexpected number of checks (script altered or incomplete).'
         WHEN :m1_a_other_failed > 0 OR :m1_b_failed > 0 OR :m1_ce_ctx_failed > 0 OR :m1_ce_zero_failed > 0
              OR :m1_ce_priv_failed > 0 OR :m1_ce_rls_failed > 0
           THEN 'STOP AND INVESTIGATE: function metadata, RLS, role, privilege or context checks are inconsistent.'
         WHEN :'m1_owner_bypass' = 'false' AND :m1_ce_lookup_failed = :m1_ce_lookup_total
           THEN 'M-1 FAILURE MODE CONFIRMED: owner lacks superuser/BYPASSRLS and every lookup returned zero rows.'
         WHEN :'m1_owner_bypass' = 'true' AND :m1_ce_lookup_failed = 0
           THEN 'RUNTIME LOOKUP WORKS IN THIS SCRATCH CONFIGURATION. Least-privilege owner decision (DD-04) remains open; this does not prove the real database.'
         ELSE 'INCONSISTENT RESULT: owner attributes and lookup results disagree. Stop and investigate.'
       END AS m1_verdict,
       CASE WHEN :m1_a_failed = 0 AND :m1_b_failed = 0 AND :m1_ce_failed = 0 AND :m1_post_failed = 0
             AND :m1_a_total = 18 AND :m1_b_total = 31 AND :m1_ce_total = 37 AND :m1_post_total = 6
            THEN 'true' ELSE 'false' END AS m1_all_pass,
       format('Part A %s/%s, Part B %s/%s, Parts C-E %s/%s, post-check %s/%s passed',
              :m1_a_total - :m1_a_failed, :m1_a_total, :m1_b_total - :m1_b_failed, :m1_b_total,
              :m1_ce_total - :m1_ce_failed, :m1_ce_total, :m1_post_total - :m1_post_failed, :m1_post_total)
         AS m1_summary
\gset

\echo ''
\echo '=== SUMMARY ==='
\echo :m1_summary
\echo 'VERDICT:' :m1_verdict

\if :m1_all_pass
\echo 'M1 RESULT: ALL CHECKS PASSED'
\else
\echo 'M1 RESULT: NOT PASSED (see FAIL lines and VERDICT above)'
DO $fail$ BEGIN RAISE EXCEPTION 'M1 verification did not pass'; END $fail$;
\endif
