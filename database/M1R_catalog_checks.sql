-- =============================================================================
-- M1R_catalog_checks.sql  -  revised M1 catalog verification, read-only  (rev. 2)
-- [rev. 2] execution-safety note added; function-body checks F15/F16 restored
-- (expected number of checks 44 -> 46). All other checks are unchanged.
--
-- STATUS: proposed, NOT executed. Run only manually, after explicit owner
-- approval. It replaces the superuser-only Parts A and B of M1_verify.sql
-- (which stays unchanged and is NOT used under the no-superuser rule; its check
-- A09 expects the old search_path and would fail against the hardened function).
--
-- Run as m1s_auditor (any NON-superuser login works; superusers are refused),
-- connected ONLY to ai_call_m1_scratch, at rest: after action=transfer and
-- before action=grant_tester, and again after action=revoke_tester:
--   psql -X -v ON_ERROR_STOP=1 -h localhost -p 5432 -U m1s_auditor -d ai_call_m1_scratch -f database/M1R_catalog_checks.sql
-- [rev. 2] Run this command on its own (it asks for a password; never paste it
-- together with other commands). Run the FINAL catalog check only after
-- M1R_dd04_scratch_setup.sql -v m1r_action=revoke_tester reported DONE:
-- F14 and T01 deliberately fail while the temporary tester permissions exist.
--
-- Read-only by construction: SELECT on system catalogs and privilege functions
-- inside BEGIN READ ONLY ... ROLLBACK. Password hashes are never selected.
--
-- Sections: F = function, O = lookup-owner security, R = RLS / roles / triggers,
-- T = scratch test roles at rest. [rev. 2] F15/F16 compare the function body
-- with migration 012 lines 267-292 after normalization (lower case, whitespace
-- collapsed, no spaces next to ( ) , = < > ;): F15 lists any missing expected
-- clause, F16 requires the whole normalized body to be identical.
-- Also usable after a future restore as a static verification of the lookup
-- owner (role, attributes, ownership, search_path, grants, function body); the
-- controlled test-account resolution is covered by M1R_runtime_checks.sql.
--
-- Exit code 0 = every check passed. Exit code 3 = guard refusal, error, any
-- FAIL, or an unexpected number of checks.
-- =============================================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\pset footer off
\pset null '(null)'

SELECT CASE WHEN pg_catalog.current_database() = 'ai_call_m1_scratch' THEN 'true' ELSE 'false' END AS m1c_db_ok,
       CASE WHEN COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = session_user), TRUE)
              OR COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), TRUE)
            THEN 'true' ELSE 'false' END AS m1c_is_superuser,
       pg_catalog.current_database() AS m1c_db,
       session_user AS m1c_runner
\gset

\if :m1c_is_superuser
\echo 'M1R CATALOG: BLOCKED - superuser sessions are prohibited; do not use postgres or any superuser as a workaround.'
SELECT 1 / 0 AS m1c_stop;
\endif
\if :m1c_db_ok
\else
\echo 'M1R CATALOG: BLOCKED - connect to ai_call_m1_scratch only (connected to' :m1c_db ').'
SELECT 1 / 0 AS m1c_stop;
\endif

\set m1c_expected_checks 46

BEGIN READ ONLY;

WITH RECURSIVE
fn AS (
    SELECT p.oid, p.proowner, p.prosecdef, p.provolatile, p.proconfig, p.proacl, p.proretset,
           p.pronargdefaults, p.proallargtypes, p.proargmodes, p.proargnames, l.lanname,
           pg_catalog.regexp_replace(p.prosrc, '\s+', ' ', 'g') AS body
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_language l ON l.oid = p.prolang
    WHERE p.oid = pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)')
),
args AS (
    SELECT a.ord, a.typ, a.mode, a.name
    FROM fn, LATERAL ROWS FROM (pg_catalog.unnest(fn.proallargtypes),
                                pg_catalog.unnest(fn.proargmodes),
                                pg_catalog.unnest(fn.proargnames))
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
fn_acl AS (SELECT a.grantee, a.privilege_type, a.is_grantable FROM fn, LATERAL pg_catalog.aclexplode(fn.proacl) a),
-- [rev. 2] Function body normalized for comparison: lower case, every run of
-- whitespace collapsed to one space, and spaces next to ( ) , = < > ; removed.
-- POSIX classes and look-around only: no backslash escapes, so the result does
-- not depend on standard_conforming_strings.
fn_norm AS (
    SELECT pg_catalog.btrim(pg_catalog.regexp_replace(
               pg_catalog.regexp_replace(pg_catalog.lower(p.prosrc), '[[:space:]]+', ' ', 'g'),
               ' (?=[(),=<>;])|(?<=[(),=<>;]) ', '', 'g')) AS nbody
    FROM pg_catalog.pg_proc p
    WHERE p.oid = pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)')
),
-- Expected body: verbatim copy of migration 012 lines 267-292, normalized the same way.
exp_norm AS (
    SELECT pg_catalog.btrim(pg_catalog.regexp_replace(
               pg_catalog.regexp_replace(pg_catalog.lower($m1c_body$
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
$m1c_body$::text), '[[:space:]]+', ' ', 'g'),
               ' (?=[(),=<>;])|(?<=[(),=<>;]) ', '', 'g')) AS nbody
),
-- Expected clauses (normalized). Each fragment includes its neighbouring
-- keyword so the clauses must appear in this order and next to each other.
body_req(label, anchor, frag) AS (
    VALUES
    ('select list: exactly the 6 result columns, FROM public.users u', 'start',
        'select u.user_id,u.organization_id,o.status as organization_status,r.role_code,u.status as user_status,u.password_hash from public.users u join'),
    ('JOIN public.roles r ON r.role_id = u.role_id', 'any',
        'from public.users u join public.roles r on r.role_id=u.role_id left join'),
    ('LEFT JOIN public.organizations o ON o.organization_id = u.organization_id', 'any',
        'left join public.organizations o on o.organization_id=u.organization_id left join'),
    ('LEFT JOIN public.employees e ON e.user_id = u.user_id', 'any',
        'left join public.employees e on e.user_id=u.user_id where'),
    ('non-blank identifier guard LENGTH(TRIM(COALESCE(p_login_identifier, ''''))) > 0', 'any',
        'where length(trim(coalesce(p_login_identifier,'''')))>0 and('),
    ('identifier matches LOWER(u.email) OR LOWER(e.employee_code) against LOWER(TRIM(p_login_identifier))', 'any',
        'and(lower(u.email)=lower(trim(p_login_identifier))or lower(e.employee_code)=lower(trim(p_login_identifier)))and('),
    ('optional organization code: p_organization_code IS NULL OR o.organization_code = TRIM(p_organization_code)', 'any',
        'and(p_organization_code is null or o.organization_code=trim(p_organization_code))order by'),
    ('ends with ORDER BY u.user_id LIMIT 5', 'end',
        'order by u.user_id limit 5;')
),
body_missing AS (
    SELECT r.label
    FROM body_req r LEFT JOIN fn_norm f ON TRUE
    WHERE f.nbody IS NULL
       OR NOT CASE r.anchor
                  WHEN 'start' THEN pg_catalog.strpos(f.nbody, r.frag) = 1
                  WHEN 'end'   THEN pg_catalog.right(f.nbody, pg_catalog.length(r.frag)) = r.frag
                  ELSE pg_catalog.strpos(f.nbody, r.frag) > 0
              END
),
lo AS (
    SELECT r.oid, r.rolname, r.rolcanlogin, r.rolinherit, r.rolbypassrls, r.rolsuper, r.rolcreaterole,
           r.rolcreatedb, r.rolreplication
    FROM pg_catalog.pg_roles r WHERE r.rolname = 'm1s_lookup_owner'
),
app  AS (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'ai_call_app'),
plat AS (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'ai_call_platform'),
-- Every column auth_find_login_accounts reads (migration 012 lines 267-290).
needed(tbl, col) AS (
    VALUES ('users', 'user_id'), ('users', 'organization_id'), ('users', 'status'), ('users', 'password_hash'),
           ('users', 'email'), ('users', 'role_id'), ('roles', 'role_id'), ('roles', 'role_code'),
           ('organizations', 'organization_id'), ('organizations', 'status'), ('organizations', 'organization_code'),
           ('employees', 'user_id'), ('employees', 'employee_code')
),
lo_col_acl AS (
    SELECT c.relname::text AS tbl, att.attname::text AS col, a.privilege_type, a.is_grantable
    FROM pg_catalog.pg_attribute att
    JOIN pg_catalog.pg_class c     ON c.oid = att.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace,
         LATERAL pg_catalog.aclexplode(att.attacl) a
    WHERE a.grantee = (SELECT oid FROM lo) AND att.attnum > 0
),
lo_rel_acl AS (
    SELECT c.relname, c.relkind, a.privilege_type
    FROM pg_catalog.pg_class c, LATERAL pg_catalog.aclexplode(c.relacl) a
    WHERE a.grantee = (SELECT oid FROM lo)
),
lo_nsp_acl AS (
    SELECT n.nspname::text AS nspname, a.privilege_type
    FROM pg_catalog.pg_namespace n, LATERAL pg_catalog.aclexplode(n.nspacl) a
    WHERE a.grantee = (SELECT oid FROM lo)
),
lo_owned AS (
    SELECT d.dbid, d.classid, d.objid
    FROM pg_catalog.pg_shdepend d
    WHERE d.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass
      AND d.refobjid = (SELECT oid FROM lo) AND d.deptype = 'o'
),
tenant_tables(t) AS (
    VALUES ('organizations'), ('users'), ('departments'), ('employees'), ('call_categories'), ('product_services'),
           ('call_recordings'), ('recording_metadata'), ('audit_logs'), ('notifications'),
           ('organization_subscriptions'), ('usage_logs')
),
reference_tables(t) AS (VALUES ('roles'), ('permissions'), ('role_permissions'), ('subscription_plans')),
tbl AS (
    SELECT c.relname::text AS relname, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
),
pol AS (
    SELECT c.relname::text AS tablename, p.polname::text AS policyname, p.polpermissive, p.polcmd, p.polroles,
           pg_catalog.regexp_replace(COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), ''), '\s', '', 'g')      AS using_expr,
           pg_catalog.regexp_replace(COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), ''), '\s', '', 'g') AS check_expr
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c     ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
),
consts AS (
    SELECT '^\(*\(?organization_id\)?(::text)?=(public\.)?app_current_organization_id\(\)\)*$'::text AS org_re,
           '^\(*\(?recipient_user_id\)?=(public\.)?app_current_user_id\(\)\)*$'::text           AS rcpt_re
),
app_grant_tree AS (
    WITH RECURSIVE tree(member) AS (
        SELECT am.member
        FROM pg_catalog.pg_auth_members am
        WHERE am.roleid = (SELECT oid FROM app)
        UNION
        SELECT am.member
        FROM pg_catalog.pg_auth_members am
        JOIN tree t ON am.roleid = t.member
    )
    SELECT DISTINCT member AS oid FROM tree
),
app_logins AS (
    SELECT r.oid, r.rolname, r.rolsuper, r.rolbypassrls
    FROM pg_catalog.pg_roles r
    JOIN app_grant_tree g ON g.oid = r.oid
    WHERE r.rolcanlogin = true
      AND (
          pg_catalog.pg_has_role(r.oid, (SELECT oid FROM app), 'USAGE')
          OR pg_catalog.pg_has_role(r.oid, (SELECT oid FROM app), 'SET')
      )
),
privileged_roles AS (
    SELECT oid, rolname
    FROM pg_catalog.pg_roles
    WHERE rolsuper = true OR rolbypassrls = true
),
trg AS (
    SELECT t.tgname::text AS tgname, c.relname::text AS relname, t.tgenabled, t.tgtype, p.proname::text AS fname,
           p.prosecdef, p.proacl
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
    WHERE n.nspname = 'public' AND NOT t.tgisinternal
),
scratch AS (SELECT r.* FROM pg_catalog.pg_roles r WHERE r.rolname IN ('m1s_migrator', 'm1s_tester', 'm1s_auditor')),
checks(id, kind, descr, ok, info) AS (
    VALUES
    -- ---- F: function -------------------------------------------------------
    ('F01', 'check', 'exactly one function named auth_find_login_accounts exists and it is public.auth_find_login_accounts(text, text)',
        (SELECT count(*) FROM pg_catalog.pg_proc WHERE proname = 'auth_find_login_accounts') = 1 AND EXISTS (SELECT 1 FROM fn),
        NULL::text),
    ('F02', 'check', 'input arguments are exactly (p_login_identifier text, p_organization_code text), one default',
        EXISTS (SELECT 1 FROM fn) AND (SELECT pronargdefaults = 1 FROM fn)
        AND NOT EXISTS (SELECT 1 FROM exp_in e FULL JOIN in_args a ON a.pos = e.pos
                        WHERE a.pos IS NULL OR e.pos IS NULL OR a.name IS DISTINCT FROM e.name OR a.typ IS DISTINCT FROM e.typ),
        NULL),
    ('F03', 'check', 'returns a set of exactly the 6 columns of migration 012, in order (names and type OIDs)',
        COALESCE((SELECT proretset FROM fn), FALSE)
        AND NOT EXISTS (SELECT 1 FROM exp_out e FULL JOIN out_cols c ON c.pos = e.pos
                        WHERE c.pos IS NULL OR e.pos IS NULL OR c.name IS DISTINCT FROM e.name OR c.typ IS DISTINCT FROM e.typ),
        NULL),
    ('F04', 'check', 'LANGUAGE sql (no dynamic SQL possible), STABLE, SECURITY DEFINER',
        COALESCE((SELECT lanname = 'sql' AND provolatile = 's' AND prosecdef FROM fn), FALSE), NULL),
    ('F05', 'check', 'configuration is exactly search_path = pg_catalog, pg_temp',
        COALESCE((SELECT pg_catalog.cardinality(proconfig) = 1
                         AND pg_catalog.translate(proconfig[1], ' "', '') = 'search_path=pg_catalog,pg_temp' FROM fn), FALSE),
        (SELECT 'actual: ' || COALESCE(pg_catalog.array_to_string(proconfig, '; '), '(none)') FROM fn)),
    ('F06', 'check', 'body references users, roles, organizations, employees ONLY schema-qualified as public.<table>',
        COALESCE((SELECT pg_catalog.regexp_count(body, '(?<!public\.)\m(users|roles|organizations|employees)\M') = 0
                         AND pg_catalog.regexp_count(body, 'public\.(users|roles|organizations|employees)\M') = 4 FROM fn), FALSE),
        NULL),
    ('F07', 'check', 'body does not read or set tenant context',
        COALESCE((SELECT pg_catalog.strpos(body, 'app_current_') = 0 AND pg_catalog.strpos(body, 'set_config') = 0
                         AND pg_catalog.strpos(body, 'current_setting') = 0 FROM fn), FALSE), NULL),
    ('F08', 'check', 'function owner is m1s_lookup_owner',
        (SELECT proowner FROM fn) IS NOT DISTINCT FROM (SELECT oid FROM lo) AND EXISTS (SELECT 1 FROM lo),
        (SELECT 'actual: ' || pg_catalog.pg_get_userbyid(proowner) FROM fn)),
    ('F09', 'check', 'explicit ACL present (NULL would mean default PUBLIC EXECUTE)',
        COALESCE((SELECT proacl IS NOT NULL FROM fn), FALSE), NULL),
    ('F10', 'check', 'PUBLIC has no EXECUTE',
        COALESCE((SELECT proacl IS NOT NULL FROM fn), FALSE) AND NOT EXISTS (SELECT 1 FROM fn_acl WHERE grantee = 0), NULL),
    ('F11', 'check', 'ai_call_app can EXECUTE (production permission model)',
        EXISTS (SELECT 1 FROM fn) AND EXISTS (SELECT 1 FROM app)
        AND pg_catalog.has_function_privilege((SELECT oid FROM app), (SELECT oid FROM fn), 'EXECUTE'), NULL),
    ('F12', 'check', 'ai_call_platform cannot EXECUTE',
        EXISTS (SELECT 1 FROM fn) AND EXISTS (SELECT 1 FROM plat)
        AND NOT pg_catalog.has_function_privilege((SELECT oid FROM plat), (SELECT oid FROM fn), 'EXECUTE'), NULL),
    ('F13', 'check', 'ACL is exactly {owner EXECUTE, ai_call_app EXECUTE without grant option}',
        (SELECT count(*) FROM fn_acl) = 2
        AND NOT EXISTS (SELECT 1 FROM fn_acl
                        WHERE grantee NOT IN ((SELECT oid FROM lo), (SELECT oid FROM app)) OR privilege_type <> 'EXECUTE'
                           OR (grantee = (SELECT oid FROM app) AND is_grantable)),
        (SELECT pg_catalog.string_agg(CASE grantee WHEN 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(grantee)::text END
                                      || '=' || privilege_type, ', ') FROM fn_acl)),
    ('F14', 'check', 'scratch roles m1s_migrator, m1s_tester, m1s_auditor have no EXECUTE at rest',
        EXISTS (SELECT 1 FROM fn)
        AND NOT EXISTS (SELECT 1 FROM scratch s WHERE pg_catalog.has_function_privilege(s.oid, (SELECT oid FROM fn), 'EXECUTE')),
        NULL),
    ('F15', 'check', '[rev. 2] function body has the expected clauses of migration 012 in order (joins users/roles/organizations/employees, identifier match, optional organization code, ORDER BY u.user_id LIMIT 5) and is one statement',
        EXISTS (SELECT 1 FROM fn_norm) AND NOT EXISTS (SELECT 1 FROM body_missing)
        AND COALESCE((SELECT pg_catalog.regexp_count(nbody, ';') = 1 FROM fn_norm), FALSE),
        NULLIF(pg_catalog.concat_ws('; ',
            (SELECT 'missing or changed: ' || pg_catalog.string_agg(label, ' | ') FROM body_missing),
            CASE WHEN COALESCE((SELECT pg_catalog.regexp_count(nbody, ';') <> 1 FROM fn_norm), TRUE)
                 THEN 'not exactly one SQL statement' END), '')),
    ('F16', 'check', '[rev. 2] whole function body identical to migration 012 lines 267-292 (ignoring whitespace and letter case only)',
        COALESCE((SELECT f.nbody = e.nbody FROM fn_norm f, exp_norm e), FALSE),
        (SELECT CASE WHEN f.nbody = e.nbody THEN NULL
                     ELSE pg_catalog.format('first difference at normalized character %s: actual "%s" expected "%s"',
                                            d.pos, pg_catalog.substr(f.nbody, d.pos, 40), pg_catalog.substr(e.nbody, d.pos, 40))
                END
         FROM fn_norm f, exp_norm e,
              LATERAL (SELECT min(i) AS pos
                       FROM pg_catalog.generate_series(1, GREATEST(pg_catalog.length(f.nbody), pg_catalog.length(e.nbody))) AS i
                       WHERE pg_catalog.substr(f.nbody, i, 1) IS DISTINCT FROM pg_catalog.substr(e.nbody, i, 1)) d)),
    -- ---- O: lookup-owner security -----------------------------------------
    ('O01', 'check', 'm1s_lookup_owner exists and is NOLOGIN', COALESCE((SELECT NOT rolcanlogin FROM lo), FALSE), NULL),
    ('O02', 'check', 'm1s_lookup_owner is NOINHERIT',      COALESCE((SELECT NOT rolinherit FROM lo), FALSE), NULL),
    ('O03', 'check', 'm1s_lookup_owner has BYPASSRLS',    COALESCE((SELECT rolbypassrls FROM lo), FALSE), NULL),
    ('O04', 'check', 'm1s_lookup_owner is not SUPERUSER, CREATEROLE, CREATEDB or REPLICATION',
        COALESCE((SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication) FROM lo), FALSE), NULL),
    ('O05', 'check', 'm1s_lookup_owner is a member of no role',
        EXISTS (SELECT 1 FROM lo)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = (SELECT oid FROM lo)), NULL),
    ('O06', 'check', 'no role can SET ROLE to or inherit from m1s_lookup_owner (ADMIN-only creator grant is allowed, see INFO)',
        EXISTS (SELECT 1 FROM lo)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am
                        WHERE am.roleid = (SELECT oid FROM lo) AND (am.set_option OR am.inherit_option)), NULL),
    ('O07', 'check', 'm1s_lookup_owner owns exactly one object anywhere: this function in this database',
        (SELECT count(*) FROM lo_owned) = 1
        AND EXISTS (SELECT 1 FROM lo_owned o
                    WHERE o.dbid = (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())
                      AND o.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND o.objid = (SELECT oid FROM fn)),
        (SELECT 'owned objects: ' || count(*) FROM lo_owned)),
    ('O08', 'check', 'm1s_lookup_owner has NO CREATE on schema public (temporary CREATE was revoked)',
        EXISTS (SELECT 1 FROM lo) AND NOT pg_catalog.has_schema_privilege((SELECT oid FROM lo), 'public', 'CREATE'), NULL),
    ('O09', 'check', 'm1s_lookup_owner has USAGE on schema public',
        EXISTS (SELECT 1 FROM lo) AND pg_catalog.has_schema_privilege((SELECT oid FROM lo), 'public', 'USAGE'), NULL),
    ('O10', 'check', 'm1s_lookup_owner can SELECT every one of the 13 columns the function reads',
        EXISTS (SELECT 1 FROM lo)
        AND NOT EXISTS (SELECT 1 FROM needed n
                        WHERE NOT pg_catalog.has_column_privilege((SELECT oid FROM lo),
                                  ('public.' || n.tbl)::pg_catalog.regclass, n.col, 'SELECT')),
        NULL),
    ('O11', 'check', 'its explicit grants are exactly the 13 column SELECTs (no table-level or sequence privilege, no grant option)',
        (SELECT count(*) FROM lo_col_acl) = 13
        AND NOT EXISTS (SELECT 1 FROM lo_col_acl WHERE privilege_type <> 'SELECT' OR is_grantable)
        AND NOT EXISTS (SELECT 1 FROM needed n LEFT JOIN lo_col_acl a ON a.tbl = n.tbl AND a.col = n.col WHERE a.tbl IS NULL)
        AND NOT EXISTS (SELECT 1 FROM lo_rel_acl),
        (SELECT 'column grants: ' || count(*) FROM lo_col_acl) || (SELECT '; relation grants: ' || count(*) FROM lo_rel_acl)),
    ('O12', 'check', 'm1s_lookup_owner cannot INSERT, UPDATE, DELETE or TRUNCATE the four tables',
        EXISTS (SELECT 1 FROM lo)
        AND NOT EXISTS (SELECT 1 FROM (VALUES ('users'), ('roles'), ('organizations'), ('employees')) AS t(t)
                        WHERE pg_catalog.has_any_column_privilege((SELECT oid FROM lo), ('public.' || t.t)::pg_catalog.regclass, 'INSERT')
                           OR pg_catalog.has_any_column_privilege((SELECT oid FROM lo), ('public.' || t.t)::pg_catalog.regclass, 'UPDATE')
                           OR pg_catalog.has_table_privilege((SELECT oid FROM lo), ('public.' || t.t)::pg_catalog.regclass, 'DELETE')
                           OR pg_catalog.has_table_privilege((SELECT oid FROM lo), ('public.' || t.t)::pg_catalog.regclass, 'TRUNCATE')),
        NULL),
    ('O13', 'check', 'schema grants to it are exactly USAGE on public, and no default privileges mention it',
        (SELECT count(*) FROM lo_nsp_acl) = 1
        AND EXISTS (SELECT 1 FROM lo_nsp_acl WHERE nspname = 'public' AND privilege_type = 'USAGE')
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_default_acl d WHERE d.defaclrole = (SELECT oid FROM lo))
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_default_acl d, LATERAL pg_catalog.aclexplode(d.defaclacl) a
                        WHERE a.grantee = (SELECT oid FROM lo)),
        NULL),
    -- ---- R: RLS, group roles, triggers --------------------------------------
    ('R01', 'check', 'RLS enabled AND forced on all 12 tenant tables',
        (SELECT count(*) FROM tbl JOIN tenant_tables t ON t.t = tbl.relname WHERE relrowsecurity AND relforcerowsecurity) = 12,
        (SELECT 'not enabled+forced: ' || COALESCE(pg_catalog.string_agg(t.t, ', '), 'none')
         FROM tenant_tables t LEFT JOIN tbl ON tbl.relname = t.t
         WHERE NOT COALESCE(tbl.relrowsecurity AND tbl.relforcerowsecurity, FALSE))),
    ('R02', 'check', 'RLS not enabled on the 4 global reference tables (as designed in migration 012)',
        (SELECT count(*) FROM tbl JOIN reference_tables t ON t.t = tbl.relname WHERE NOT relrowsecurity) = 4, NULL),
    ('R03', 'check', '12 restrictive guard policies <table>_tenant_guard: FOR ALL, TO PUBLIC, USING and WITH CHECK organization_id = app_current_organization_id()',
        (SELECT count(*) FROM pol p JOIN tenant_tables t ON p.tablename = t.t
         WHERE p.policyname = t.t || '_tenant_guard' AND NOT p.polpermissive AND p.polcmd = '*' AND p.polroles = '{0}'::oid[]
           AND p.using_expr ~ (SELECT org_re FROM consts) AND p.check_expr ~ (SELECT org_re FROM consts)) = 12, NULL),
    ('R04', 'check', '11 permissive access policies <table>_tenant_access (all tenant tables except notifications) with the same expression',
        (SELECT count(*) FROM pol p JOIN tenant_tables t ON p.tablename = t.t
         WHERE t.t <> 'notifications' AND p.policyname = t.t || '_tenant_access' AND p.polpermissive AND p.polcmd = '*'
           AND p.polroles = '{0}'::oid[]
           AND p.using_expr ~ (SELECT org_re FROM consts) AND p.check_expr ~ (SELECT org_re FROM consts)) = 11, NULL),
    ('R05', 'check', 'notifications: select_own (SELECT, own recipient), update_own (UPDATE, own recipient), insert_same_org (INSERT, own organization)',
        EXISTS (SELECT 1 FROM pol WHERE tablename = 'notifications' AND policyname = 'notifications_select_own'
                AND polpermissive AND polcmd = 'r' AND polroles = '{0}'::oid[] AND using_expr ~ (SELECT rcpt_re FROM consts))
        AND EXISTS (SELECT 1 FROM pol WHERE tablename = 'notifications' AND policyname = 'notifications_update_own'
                AND polpermissive AND polcmd = 'w' AND polroles = '{0}'::oid[]
                AND using_expr ~ (SELECT rcpt_re FROM consts) AND check_expr ~ (SELECT rcpt_re FROM consts))
        AND EXISTS (SELECT 1 FROM pol WHERE tablename = 'notifications' AND policyname = 'notifications_insert_same_org'
                AND polpermissive AND polcmd = 'a' AND polroles = '{0}'::oid[] AND check_expr ~ (SELECT org_re FROM consts)),
        NULL),
    ('R06', 'check', 'exactly 26 policies on the tenant tables, none on other public tables, all TO PUBLIC (no role-specific exemption)',
        (SELECT count(*) FROM pol p JOIN tenant_tables t ON p.tablename = t.t) = 26
        AND (SELECT count(*) FROM pol) = 26
        AND NOT EXISTS (SELECT 1 FROM pol WHERE polroles <> '{0}'::oid[]),
        (SELECT 'policies in public: ' || count(*) FROM pol)),
    ('R07', 'check', 'ai_call_app and ai_call_platform are NOLOGIN, not SUPERUSER, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION',
        (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('ai_call_app', 'ai_call_platform')
           AND NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)) = 2, NULL),
    ('R08', 'check', 'no effective application login can become SUPERUSER or bypass RLS through direct attributes or role membership',
        EXISTS (SELECT 1 FROM app)
        AND (SELECT count(*) FROM pg_catalog.pg_roles WHERE oid = (SELECT oid FROM app) AND (rolsuper OR rolbypassrls)) = 0
        AND (SELECT count(*) FROM app_logins WHERE rolsuper OR rolbypassrls) = 0
        AND NOT EXISTS (
            SELECT 1
            FROM app_logins l
            CROSS JOIN privileged_roles p
            WHERE l.oid <> p.oid
              AND pg_catalog.pg_has_role(l.oid, p.oid, 'SET')
        ),
        format('Role ai_call_app exists: %s; Effective app logins: %s; Direct violations: %s; Privileged roles reachable via SET: %s',
            CASE WHEN EXISTS (SELECT 1 FROM app) THEN 'YES' ELSE 'NO' END,
            (SELECT coalesce(string_agg(rolname, ', '), 'NONE') FROM app_logins),
            (SELECT coalesce(string_agg(rolname, ', '), 'NONE')
             FROM (
                 SELECT rolname FROM pg_catalog.pg_roles WHERE oid = (SELECT oid FROM app) AND (rolsuper OR rolbypassrls)
                 UNION ALL
                 SELECT rolname FROM app_logins WHERE rolsuper OR rolbypassrls
             ) dv),
            (SELECT coalesce(string_agg(format('%s->%s', l.rolname, p.rolname), ', '), 'NONE')
             FROM app_logins l
             CROSS JOIN privileged_roles p
             WHERE l.oid <> p.oid
               AND pg_catalog.pg_has_role(l.oid, p.oid, 'SET')))),
    ('R09', 'check', 'ai_call_app is not a member of ai_call_platform, and m1s_lookup_owner is not reachable from ai_call_app',
        EXISTS (SELECT 1 FROM app) AND EXISTS (SELECT 1 FROM plat) AND EXISTS (SELECT 1 FROM lo)
        AND NOT pg_catalog.pg_has_role((SELECT oid FROM app), (SELECT oid FROM plat), 'MEMBER')
        AND NOT pg_catalog.pg_has_role((SELECT oid FROM app), (SELECT oid FROM lo), 'MEMBER'), NULL),
    ('R10', 'check', 'ai_call_app holds SELECT on public.users, public.employees, public.organizations (migration 012 grants intact)',
        EXISTS (SELECT 1 FROM app)
        AND pg_catalog.has_table_privilege((SELECT oid FROM app), 'public.users', 'SELECT')
        AND pg_catalog.has_table_privilege((SELECT oid FROM app), 'public.employees', 'SELECT')
        AND pg_catalog.has_table_privilege((SELECT oid FROM app), 'public.organizations', 'SELECT'), NULL),
    ('R11', 'check', 'SUPER_ADMIN protection trigger trg_users_enforce_role_rules: enabled, BEFORE INSERT OR UPDATE FOR EACH ROW, not SECURITY DEFINER',
        EXISTS (SELECT 1 FROM trg WHERE tgname = 'trg_users_enforce_role_rules' AND relname = 'users' AND tgenabled = 'O'
                AND tgtype = 23 AND fname = 'users_enforce_role_rules' AND NOT prosecdef), NULL),
    ('R12', 'check', 'audit actor trigger trg_audit_logs_validate_actor (migration 014): enabled, BEFORE INSERT FOR EACH ROW, SECURITY INVOKER, no PUBLIC EXECUTE',
        EXISTS (SELECT 1 FROM trg WHERE tgname = 'trg_audit_logs_validate_actor' AND relname = 'audit_logs' AND tgenabled = 'O'
                AND tgtype = 7 AND fname = 'audit_logs_validate_actor' AND NOT prosecdef AND proacl IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(proacl) a WHERE a.grantee = 0)), NULL),
    ('R13', 'check', 'audit_logs append-only triggers (migration 008) present and enabled',
        EXISTS (SELECT 1 FROM trg WHERE tgname = 'trg_audit_logs_no_update_delete' AND relname = 'audit_logs' AND tgenabled = 'O')
        AND EXISTS (SELECT 1 FROM trg WHERE tgname = 'trg_audit_logs_no_truncate' AND relname = 'audit_logs' AND tgenabled = 'O'),
        NULL),
    -- ---- T: scratch test roles at rest ----------------------------------------
    ('T01', 'check', 'm1s_tester at rest: LOGIN only, no SUPERUSER/BYPASSRLS/CREATEROLE/CREATEDB, no memberships, cannot reach m1s_lookup_owner',
        EXISTS (SELECT 1 FROM scratch WHERE rolname = 'm1s_tester' AND rolcanlogin
                AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am JOIN scratch s ON s.oid = am.member WHERE s.rolname = 'm1s_tester')
        AND NOT pg_catalog.pg_has_role('m1s_tester', (SELECT oid FROM lo), 'MEMBER'), NULL),
    ('T02', 'check', 'm1s_auditor: no attributes beyond LOGIN, no memberships',
        EXISTS (SELECT 1 FROM scratch WHERE rolname = 'm1s_auditor'
                AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am JOIN scratch s ON s.oid = am.member WHERE s.rolname = 'm1s_auditor'),
        NULL),
    ('T03', 'check', 'm1s_migrator: no SUPERUSER/BYPASSRLS/CREATEROLE/CREATEDB, no memberships (temporary SET on m1s_lookup_owner removed)',
        EXISTS (SELECT 1 FROM scratch WHERE rolname = 'm1s_migrator'
                AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am JOIN scratch s ON s.oid = am.member WHERE s.rolname = 'm1s_migrator'),
        NULL),
    ('T04', 'check', 'scratch database: owned by m1s_migrator and PUBLIC holds no privilege on it (DD-06)',
        EXISTS (SELECT 1 FROM pg_catalog.pg_database d
                WHERE d.datname = pg_catalog.current_database() AND pg_catalog.pg_get_userbyid(d.datdba) = 'm1s_migrator'
                  AND d.datacl IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(d.datacl) a WHERE a.grantee = 0)), NULL),
    -- ---- information ---------------------------------------------------------
    ('X90', 'info', 'runner and server', TRUE,
        pg_catalog.format('runner=%s server=%s', session_user, pg_catalog.current_setting('server_version'))),
    ('X91', 'info', 'ADMIN-only grants on m1s_lookup_owner (automatic creator grant; no SET, no INHERIT)', TRUE,
        (SELECT COALESCE(pg_catalog.string_agg(pg_catalog.pg_get_userbyid(am.member)::text, ', '), 'none')
         FROM pg_catalog.pg_auth_members am WHERE am.roleid = (SELECT oid FROM lo) AND am.admin_option))
)
SELECT count(*) FILTER (WHERE kind = 'check')                              AS m1c_total,
       count(*) FILTER (WHERE kind = 'check' AND NOT COALESCE(ok, FALSE))  AS m1c_failed,
       CASE WHEN count(*) FILTER (WHERE kind = 'check' AND NOT COALESCE(ok, FALSE)) = 0
             AND count(*) FILTER (WHERE kind = 'check') = :m1c_expected_checks
            THEN 'true' ELSE 'false' END                                    AS m1c_all_pass,
       pg_catalog.string_agg(pg_catalog.format('%s  %s  %s%s',
                  CASE WHEN kind = 'info' THEN 'INFO' WHEN COALESCE(ok, FALSE) THEN 'PASS' ELSE 'FAIL' END,
                  id, descr, CASE WHEN info IS NULL THEN '' ELSE ': ' || info END),
             E'\n' ORDER BY id)                                             AS m1c_report
FROM checks
\gset

ROLLBACK;

\echo ''
\echo '=== M1R CATALOG CHECKS (read-only; runner:' :m1c_runner ') ==='
\echo :m1c_report
\echo ''
\echo 'Checks:' :m1c_total '(expected' :m1c_expected_checks ')  FAILED:' :m1c_failed

\if :m1c_all_pass
\echo 'M1R CATALOG RESULT: ALL CHECKS PASSED (static catalog state only; not a runtime validation).'
\else
\echo 'M1R CATALOG RESULT: NOT PASSED - stop and report this output.'
SELECT 1 / 0 AS m1c_stop;
\endif
