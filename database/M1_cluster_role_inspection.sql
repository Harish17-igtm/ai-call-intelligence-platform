-- =============================================================================
-- M1_cluster_role_inspection.sql  -  M1 cluster role inspection, read-only  (rev. 6)
-- [rev. 6] Superuser-session guard added (section 0) and this operator header
-- restored. The 30 checks K01-K30 and their logic are unchanged from rev. 5.
--
-- STATUS: proposed, NOT executed. Run only manually, after explicit owner
-- approval. Preparing or reviewing this file does not authorize running it.
--
-- Purpose: inspect the cluster-wide roles around ai_call_app and
-- ai_call_platform before the M1 scratch verification: group-role attributes,
-- direct and transitive memberships, effective access (INHERIT / SET ROLE),
-- ADMIN OPTION, escalation paths to SUPERUSER / BYPASSRLS / CREATEROLE /
-- REPLICATION roles, dangerous built-in roles and object owners, role and
-- database settings, and object ownership. Section 9 rates 30 checks (K01-K30)
-- as SAFE, REVIEW, INFO, UNSAFE or INCOMPLETE. ADMIN OPTION is read from
-- pg_auth_members.admin_option (held by the role itself or by any role it
-- reaches upward); this can over-report but never under-reports.
--
-- Read-only: SELECT statements on system catalogs, the inspection inside
-- BEGIN READ ONLY ... ROLLBACK, plus psql meta-commands (psql 10 or later).
-- Nothing is created, granted or changed. No password or secret is read.
--
-- Databases: ONLY postgres or ai_call_m1_scratch; any other is refused.
-- Login: NEVER postgres or any other superuser. Superuser sessions are refused
-- (session_user and current_user are both checked). For the M1 scratch run,
-- connect as m1s_auditor. Run the command on its own (psql asks for the
-- password; never put a password in files or chat). -X and -v ON_ERROR_STOP=1
-- are required:
--   psql -X -v ON_ERROR_STOP=1 -h localhost -p 5432 -U m1s_auditor -d ai_call_m1_scratch -f database/M1_cluster_role_inspection.sql
-- Object ownership (K24) is visible only for the connected database: a run on
-- postgres ALWAYS ends INCOMPLETE (exit code 3); only the ai_call_m1_scratch
-- run can pass.
--
-- Exit code 0 = no UNSAFE, no INCOMPLETE and exactly 30 checks.
-- Exit code 3 = guard refusal (superuser session, wrong database, server older
--               than 10), an error, any UNSAFE or INCOMPLETE finding, or an
--               unexpected number of checks.
-- REVIEW never changes the exit code. Every REVIEW (and INFO) line must be
-- inspected manually even when the script exits 0, and exit 0 is not a
-- complete database security approval (see K30).
--
-- K22 limitation: PostgreSQL hides custom placeholder settings such as app.*
-- from pg_settings, and pg_file_settings is readable only by superusers unless
-- explicitly granted. K22 = REVIEW therefore means server-level app.* presets
-- (configuration file, command line, environment) may NOT have been fully
-- checked; with m1s_auditor K22 is always REVIEW. Even K22 = SAFE does not
-- cover command-line or environment presets. Section 6b "CURRENT SESSION"
-- shows the tenant-context values this session actually received.
-- =============================================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\pset footer off
\pset null '(null)'

-- -----------------------------------------------------------------------------
-- 0. Guard, version and capability detection (SELECT only)
-- -----------------------------------------------------------------------------
-- [rev. 6] Superuser-session guard: the first SQL statement, before any
-- inspection query. Refuses when the SESSION user or the CURRENT user is a
-- superuser, so SET ROLE cannot hide a superuser session; a role row that
-- cannot be found also counts as superuser (fail closed). ON_ERROR_STOP turns
-- the division by zero into psql exit code 3.
SELECT CASE WHEN COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = session_user), TRUE)
              OR COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), TRUE)
            THEN 'true' ELSE 'false' END AS m1r_is_superuser,
       session_user AS m1r_session_user,
       current_user AS m1r_current_user
\gset

\if :m1r_is_superuser
\echo 'M1R GUARD: refusing to run as a SUPERUSER (session_user:' :m1r_session_user ', current_user:' :m1r_current_user ').'
\echo 'Superuser connections are prohibited for M1. Do NOT use postgres or any other superuser; for the scratch run connect as m1s_auditor.'
SELECT 1 / 0 AS m1r_superuser_stop;
\endif

SELECT CASE WHEN current_database() IN ('postgres', 'ai_call_m1_scratch') THEN 'true' ELSE 'false' END AS m1r_db_ok,
       current_database()                                                                  AS m1r_db,
       CASE WHEN pg_catalog.current_setting('server_version_num')::int >= 160000
            THEN 'true' ELSE 'false' END                                                    AS m1r_pg16,
       CASE WHEN pg_catalog.current_setting('server_version_num')::int >= 100000
            THEN 'true' ELSE 'false' END                                                    AS m1r_pg10,
       pg_catalog.current_setting('server_version')                                        AS m1r_version
\gset

\if :m1r_db_ok
\else
\echo 'M1R GUARD: refusing to run in database' :m1r_db '- connect to postgres or ai_call_m1_scratch only.'
SELECT 1 / 0 AS m1r_guard_stop;
\endif

\if :m1r_pg10
\else
\echo 'M1R GUARD: PostgreSQL 10 or later is required (server is' :m1r_version ').'
SELECT 1 / 0 AS m1r_version_stop;
\endif

-- pg_has_role privilege used for "can SET ROLE": 'SET' exists only in 16+;
-- before 16 every member can SET ROLE, which is exactly 'MEMBER'.
\if :m1r_pg16
\set m1r_set_priv 'SET'
\else
\set m1r_set_priv 'MEMBER'
\endif

-- pg_file_settings is readable only with the right privileges (normally
-- superuser). Test first so a permission limit can never abort the run.
SELECT CASE WHEN pg_catalog.has_table_privilege('pg_catalog.pg_file_settings', 'SELECT')
             AND pg_catalog.has_function_privilege('pg_catalog.pg_show_all_file_settings()', 'EXECUTE')
            THEN 'true' ELSE 'false' END AS m1r_can_file
\gset

\if :m1r_can_file
\set m1r_file_appctx 'EXISTS (SELECT 1 FROM pg_catalog.pg_file_settings f WHERE f.name IN (''app.current_organization_id'', ''app.current_user_id''))'
\else
\set m1r_file_appctx 'FALSE'
\endif

-- K14 (L1): does the DIRECT grant of ai_call_platform to the login carry INHERIT?
-- 16+: the grant's own inherit_option (any of possibly several grants).
-- <16: a direct grant exists and the member has rolinherit (pre-16 semantics).
-- The expression refers to the alias m (a row of mem) in the plat_logins CTE.
\if :m1r_pg16
\set m1r_direct_inherit_expr 'EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am WHERE am.roleid = m.group_oid AND am.member = m.oid AND am.inherit_option)'
\else
\set m1r_direct_inherit_expr '(EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am WHERE am.roleid = m.group_oid AND am.member = m.oid) AND m.rolinherit)'
\endif

-- L2: maximum membership-path depth followed by every recursive query. If any
-- path reaches it with further edges unexplored, K29 reports INCOMPLETE.
\set m1r_max_depth 20

\set m1r_expected_checks 30

BEGIN READ ONLY;

\echo ''
\echo '=== 0. CONNECTION ==='
SELECT current_database()     AS database,
       session_user           AS runner,
       :'m1r_version'         AS server_version,
       :'m1r_pg16'            AS pg16_membership_options,
       :'m1r_set_priv'        AS set_role_test_privilege,
       :'m1r_can_file'        AS can_read_pg_file_settings;

-- -----------------------------------------------------------------------------
-- 1. Group roles: existence and attributes
--    Expected (migration 012 lines 310-344): both exist and are NOLOGIN,
--    NOSUPERUSER, NOBYPASSRLS; CREATE ROLE defaults also give NOCREATEROLE,
--    NOCREATEDB, NOREPLICATION. rolinherit is shown for information only: in
--    16+ it is just the default for future grants (see section 2).
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== 1. GROUP ROLES (expected: both present; login/superuser/bypassrls/createrole/createdb/replication all false) ==='
SELECT e.rolname                     AS expected_role,
       r.oid IS NOT NULL             AS present,
       r.rolcanlogin                 AS login,
       r.rolsuper                    AS superuser,
       r.rolbypassrls                AS bypassrls,
       r.rolinherit                  AS inherit_default,
       r.rolcreaterole               AS createrole,
       r.rolcreatedb                 AS createdb,
       r.rolreplication              AS replication,
       r.rolconnlimit                AS connlimit,
       r.rolvaliduntil IS NOT NULL   AS has_valid_until
FROM (VALUES ('ai_call_app'), ('ai_call_platform')) AS e(rolname)
LEFT JOIN pg_catalog.pg_roles r ON r.rolname = e.rolname
ORDER BY e.rolname;

-- -----------------------------------------------------------------------------
-- 2. DIRECT membership grants in each group (one row per grant, as stored).
--    16+: admin / inherit / set options are per grant (several grants of the
--         same membership by different grantors are possible).
--    <16: one grant per membership; admin option per grant; privileges are
--         inherited only if the MEMBER has rolinherit; SET ROLE always allowed.
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== 2. DIRECT MEMBERSHIP GRANTS in ai_call_app / ai_call_platform ==='
\if :m1r_pg16
SELECT g.rolname          AS group_role,
       m.rolname          AS member,
       m.rolcanlogin      AS member_login,
       m.rolsuper         AS member_superuser,
       m.rolbypassrls     AS member_bypassrls,
       m.rolcreaterole    AS member_createrole,
       am.admin_option,
       am.inherit_option,
       am.set_option,
       CASE WHEN am.admin_option AND NOT am.inherit_option AND NOT am.set_option
            THEN 'ADMIN only (no privileges, no SET ROLE)' ELSE '' END AS note,
       gr.rolname         AS granted_by
FROM pg_catalog.pg_auth_members am
JOIN pg_catalog.pg_roles g       ON g.oid = am.roleid
JOIN pg_catalog.pg_roles m       ON m.oid = am.member
LEFT JOIN pg_catalog.pg_roles gr ON gr.oid = am.grantor
WHERE g.rolname IN ('ai_call_app', 'ai_call_platform')
ORDER BY g.rolname, m.rolname, gr.rolname;
\else
SELECT g.rolname          AS group_role,
       m.rolname          AS member,
       m.rolcanlogin      AS member_login,
       m.rolsuper         AS member_superuser,
       m.rolbypassrls     AS member_bypassrls,
       m.rolcreaterole    AS member_createrole,
       am.admin_option,
       m.rolinherit       AS member_inherits_privileges_pre16,
       TRUE               AS member_can_set_role_pre16,
       gr.rolname         AS granted_by
FROM pg_catalog.pg_auth_members am
JOIN pg_catalog.pg_roles g       ON g.oid = am.roleid
JOIN pg_catalog.pg_roles m       ON m.oid = am.member
LEFT JOIN pg_catalog.pg_roles gr ON gr.oid = am.grantor
WHERE g.rolname IN ('ai_call_app', 'ai_call_platform')
ORDER BY g.rolname, m.rolname, gr.rolname;
\endif

-- -----------------------------------------------------------------------------
-- 3. UPWARD grants: roles that the group roles THEMSELVES belong to.
--    Expected: none. Members of a group can obtain what the group obtains:
--    privileges where the chain inherits, and SET ROLE where the chain allows
--    SET (16+) - SET ROLE does not need inheritance.
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== 3. ROLES THAT ai_call_app / ai_call_platform ARE MEMBERS OF (expected: none) ==='
\if :m1r_pg16
SELECT m.rolname AS group_role, g.rolname AS member_of, g.rolsuper AS target_superuser,
       g.rolbypassrls AS target_bypassrls, g.rolcreaterole AS target_createrole,
       am.admin_option, am.inherit_option, am.set_option, gr.rolname AS granted_by
FROM pg_catalog.pg_auth_members am
JOIN pg_catalog.pg_roles m       ON m.oid = am.member
JOIN pg_catalog.pg_roles g       ON g.oid = am.roleid
LEFT JOIN pg_catalog.pg_roles gr ON gr.oid = am.grantor
WHERE m.rolname IN ('ai_call_app', 'ai_call_platform')
ORDER BY 1, 2;
\else
SELECT m.rolname AS group_role, g.rolname AS member_of, g.rolsuper AS target_superuser,
       g.rolbypassrls AS target_bypassrls, g.rolcreaterole AS target_createrole,
       am.admin_option, gr.rolname AS granted_by
FROM pg_catalog.pg_auth_members am
JOIN pg_catalog.pg_roles m       ON m.oid = am.member
JOIN pg_catalog.pg_roles g       ON g.oid = am.roleid
LEFT JOIN pg_catalog.pg_roles gr ON gr.oid = am.grantor
WHERE m.rolname IN ('ai_call_app', 'ai_call_platform')
ORDER BY 1, 2;
\endif

-- -----------------------------------------------------------------------------
-- 4. RECURSIVE members (catalog membership in ANY form): depth 1 = direct,
--    depth > 1 = through another role. Duplicate grants are collapsed into one
--    edge before recursion; the path array prevents cycles; depth is capped.
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== 4. RECURSIVE MEMBERS (membership in any form; see 4b for effective access) ==='
WITH RECURSIVE
edges AS (
    SELECT DISTINCT am.roleid, am.member FROM pg_catalog.pg_auth_members am
),
grp AS (
    SELECT r.oid, r.rolname::text AS rolname FROM pg_catalog.pg_roles r
    WHERE r.rolname IN ('ai_call_app', 'ai_call_platform')
),
down(group_oid, group_name, member, depth, path) AS (
    SELECT g.oid, g.rolname, e.member, 1, ARRAY[g.oid, e.member]
    FROM grp g JOIN edges e ON e.roleid = g.oid
    UNION ALL
    SELECT d.group_oid, d.group_name, e.member, d.depth + 1, d.path || e.member
    FROM down d JOIN edges e ON e.roleid = d.member
    WHERE e.member <> ALL (d.path) AND d.depth < :m1r_max_depth
)
SELECT d.group_name,
       r.rolname                                                     AS member,
       d.depth,
       (SELECT pg_catalog.string_agg(x.rolname::text, ' <- ' ORDER BY u.ord)
        FROM pg_catalog.unnest(d.path) WITH ORDINALITY AS u(role_oid, ord)
        JOIN pg_catalog.pg_roles x ON x.oid = u.role_oid)            AS membership_path,
       r.rolcanlogin                                                 AS login,
       r.rolsuper                                                    AS superuser,
       r.rolbypassrls                                                AS bypassrls,
       r.rolcreaterole                                               AS createrole,
       r.rolreplication                                              AS replication
FROM down d
JOIN pg_catalog.pg_roles r ON r.oid = d.member
ORDER BY d.group_name, d.depth, r.rolname;

-- -----------------------------------------------------------------------------
-- 4b. EFFECTIVE access of every member to each group, as PostgreSQL evaluates
--     it. via_intermediate lists roles the member can SET ROLE to and that
--     inherit the group (privileges reachable even when the member itself
--     neither inherits nor can SET ROLE to the group).
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== 4b. EFFECTIVE ACCESS of each member to ai_call_app / ai_call_platform ==='
WITH RECURSIVE
edges AS (
    SELECT DISTINCT am.roleid, am.member FROM pg_catalog.pg_auth_members am
),
grp AS (
    SELECT r.oid, r.rolname::text AS rolname FROM pg_catalog.pg_roles r
    WHERE r.rolname IN ('ai_call_app', 'ai_call_platform')
),
down(group_oid, group_name, member, depth, path) AS (
    SELECT g.oid, g.rolname, e.member, 1, ARRAY[g.oid, e.member]
    FROM grp g JOIN edges e ON e.roleid = g.oid
    UNION ALL
    SELECT d.group_oid, d.group_name, e.member, d.depth + 1, d.path || e.member
    FROM down d JOIN edges e ON e.roleid = d.member
    WHERE e.member <> ALL (d.path) AND d.depth < :m1r_max_depth
),
mem AS (
    SELECT d.group_oid, d.group_name, d.member AS role_oid, pg_catalog.min(d.depth) AS min_depth
    FROM down d GROUP BY d.group_oid, d.group_name, d.member
),
up(start_oid, target, depth, path) AS (
    SELECT s.role_oid, e.roleid, 1, ARRAY[s.role_oid, e.roleid]
    FROM (SELECT DISTINCT role_oid FROM mem) s JOIN edges e ON e.member = s.role_oid
    UNION ALL
    SELECT u.start_oid, e.roleid, u.depth + 1, u.path || e.roleid
    FROM up u JOIN edges e ON e.member = u.target
    WHERE e.roleid <> ALL (u.path) AND u.depth < :m1r_max_depth
),
reach AS (SELECT DISTINCT start_oid, target FROM up),
-- [rev. 4] ADMIN OPTION from the catalog (see header): grants WITH ADMIN OPTION.
admin_grants AS (
    SELECT DISTINCT am.roleid, am.member FROM pg_catalog.pg_auth_members am WHERE am.admin_option
),
acc AS (
    SELECT m.group_name, m.group_oid, m.role_oid, m.min_depth,
           pg_catalog.pg_has_role(m.role_oid, m.group_oid, 'USAGE')                     AS inherits,
           pg_catalog.pg_has_role(m.role_oid, m.group_oid, :'m1r_set_priv')             AS can_set_role,
           -- ADMIN on the group: held by the member itself or by any role it reaches upward.
           EXISTS (SELECT 1 FROM admin_grants ag
                   WHERE ag.roleid = m.group_oid
                     AND (ag.member = m.role_oid
                          OR ag.member IN (SELECT rr.target FROM reach rr WHERE rr.start_oid = m.role_oid))) AS admin_option,
           (SELECT pg_catalog.string_agg(DISTINCT y.rolname::text, ', ')
            FROM reach rr JOIN pg_catalog.pg_roles y ON y.oid = rr.target
            WHERE rr.start_oid = m.role_oid AND rr.target <> m.group_oid
              AND pg_catalog.pg_has_role(m.role_oid, rr.target, :'m1r_set_priv')
              AND pg_catalog.pg_has_role(rr.target, m.group_oid, 'USAGE'))              AS via_intermediate
    FROM mem m
)
SELECT a.group_name,
       r.rolname          AS member,
       a.min_depth        AS depth,
       r.rolcanlogin      AS login,
       r.rolsuper         AS superuser,
       r.rolbypassrls     AS bypassrls,
       a.inherits,
       a.can_set_role,
       a.via_intermediate,
       a.admin_option,
       CASE WHEN r.rolsuper            THEN 'SUPERUSER (unrestricted; membership irrelevant)'
            WHEN a.inherits            THEN 'INHERIT: privileges used automatically'
            WHEN a.can_set_role        THEN 'SET ROLE: privileges after SET ROLE'
            WHEN a.via_intermediate IS NOT NULL
                                       THEN 'SET ROLE to an intermediate role, then INHERIT'
            WHEN a.admin_option        THEN 'ADMIN OPTION only: no privileges, but can grant this membership'
            ELSE                            'membership only: no privileges, no SET ROLE' END AS effective_access
FROM acc a
JOIN pg_catalog.pg_roles r ON r.oid = a.role_oid
ORDER BY a.group_name, a.min_depth, r.rolname;

-- -----------------------------------------------------------------------------
-- 5. Cross-group access as evaluated by PostgreSQL itself.
--    Expected: every value false.
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== 5. CROSS-GROUP ACCESS (expected: all false) ==='
SELECT CASE WHEN pg_catalog.to_regrole('ai_call_app') IS NULL OR pg_catalog.to_regrole('ai_call_platform') IS NULL
            THEN NULL ELSE pg_catalog.pg_has_role('ai_call_app', 'ai_call_platform', 'MEMBER') END AS app_member_of_platform,
       CASE WHEN pg_catalog.to_regrole('ai_call_app') IS NULL OR pg_catalog.to_regrole('ai_call_platform') IS NULL
            THEN NULL ELSE pg_catalog.pg_has_role('ai_call_app', 'ai_call_platform', 'USAGE') END  AS app_inherits_platform,
       CASE WHEN pg_catalog.to_regrole('ai_call_app') IS NULL OR pg_catalog.to_regrole('ai_call_platform') IS NULL
            THEN NULL ELSE pg_catalog.pg_has_role('ai_call_app', 'ai_call_platform', :'m1r_set_priv') END AS app_can_set_platform,
       CASE WHEN pg_catalog.to_regrole('ai_call_app') IS NULL OR pg_catalog.to_regrole('ai_call_platform') IS NULL
            THEN NULL ELSE pg_catalog.pg_has_role('ai_call_platform', 'ai_call_app', 'MEMBER') END AS platform_member_of_app,
       CASE WHEN pg_catalog.to_regrole('ai_call_app') IS NULL OR pg_catalog.to_regrole('ai_call_platform') IS NULL
            THEN NULL ELSE pg_catalog.pg_has_role('ai_call_platform', 'ai_call_app', 'USAGE') END  AS platform_inherits_app;

-- -----------------------------------------------------------------------------
-- 6. Role-level and database-level settings (pg_db_role_setting) that apply to
--    the groups, their transitive members, or to ALL roles (setrole = 0).
--    A setting on a NOLOGIN group is NOT applied to its members; settings on a
--    LOGIN role, database-wide settings and ALTER ROLE ALL settings ARE applied
--    when a session starts. Values shown only for the allow-list.
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== 6. ROLE / DATABASE SETTINGS for these roles or for all roles ==='
WITH RECURSIVE
edges AS (
    SELECT DISTINCT am.roleid, am.member FROM pg_catalog.pg_auth_members am
),
grp AS (
    SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname IN ('ai_call_app', 'ai_call_platform')
),
down(member, depth, path) AS (
    SELECT e.member, 1, ARRAY[e.roleid, e.member]
    FROM edges e WHERE e.roleid IN (SELECT oid FROM grp)
    UNION ALL
    SELECT e.member, d.depth + 1, d.path || e.member
    FROM down d JOIN edges e ON e.roleid = d.member
    WHERE e.member <> ALL (d.path) AND d.depth < :m1r_max_depth
),
subjects AS (SELECT oid FROM grp UNION SELECT member FROM down)
SELECT COALESCE(r.rolname::text, '(all roles)')       AS applies_to_role,
       r.rolcanlogin                                  AS role_can_login,
       COALESCE(d.datname::text, '(all databases)')   AS applies_in_database,
       pg_catalog.split_part(item, '=', 1)            AS setting,
       CASE WHEN pg_catalog.split_part(item, '=', 1) IN
                 ('app.current_organization_id', 'app.current_user_id', 'row_security', 'search_path',
                  'role', 'session_authorization', 'default_transaction_read_only')
            THEN pg_catalog.substr(item, pg_catalog.strpos(item, '=') + 1)
            ELSE '(value hidden)' END                  AS value
FROM pg_catalog.pg_db_role_setting s
CROSS JOIN LATERAL pg_catalog.unnest(s.setconfig) AS item
LEFT JOIN pg_catalog.pg_roles r    ON r.oid = s.setrole
LEFT JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
WHERE s.setrole = 0::oid OR s.setrole IN (SELECT oid FROM subjects)
ORDER BY 1, 3, 4;

-- -----------------------------------------------------------------------------
-- 6b. Server-wide settings (pg_settings) and current SESSION values.
--     pg_settings shows the value in effect for THIS inspection session and its
--     source. Values whose source is 'configuration file', 'command line',
--     'environment variable', 'override', 'global' or 'database' would also
--     apply to application connections. Values from 'user', 'database user',
--     'client' or 'session' reflect THIS runner's session only and do NOT
--     prove what a future application connection will inherit.
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== 6b. SERVER-WIDE SETTINGS (pg_settings; other app.* values hidden) ==='
SELECT s.name,
       CASE WHEN s.name IN ('row_security', 'search_path', 'default_transaction_read_only',
                            'app.current_organization_id', 'app.current_user_id')
            THEN s.setting ELSE '(value hidden)' END AS value,
       s.source
FROM pg_catalog.pg_settings s
WHERE s.name IN ('row_security', 'search_path', 'default_transaction_read_only')
   OR s.name LIKE 'app.%'
ORDER BY s.name;

\echo ''
\echo '=== 6b. CURRENT SESSION tenant-context values (this inspection session only; not proof for app connections) ==='
SELECT COALESCE(pg_catalog.current_setting('app.current_organization_id', true), '(not defined)') AS session_app_current_organization_id,
       COALESCE(pg_catalog.current_setting('app.current_user_id', true), '(not defined)')         AS session_app_current_user_id;

\if :m1r_can_file
\echo ''
\echo '=== 6c. CONFIGURATION FILE entries (pg_file_settings) for the allow-listed names and app.* ==='
SELECT f.name,
       CASE WHEN f.name IN ('row_security', 'search_path', 'default_transaction_read_only',
                            'app.current_organization_id', 'app.current_user_id')
            THEN f.setting ELSE '(value hidden)' END AS value,
       f.applied,
       f.error IS NOT NULL AS has_error
FROM pg_catalog.pg_file_settings f
WHERE f.name IN ('row_security', 'search_path', 'default_transaction_read_only')
   OR f.name LIKE 'app.%'
ORDER BY f.name;
\else
\echo ''
\echo '=== 6c. pg_file_settings is NOT readable with this login: configuration-file check skipped (K22 reports REVIEW). ==='
\endif

-- -----------------------------------------------------------------------------
-- 7. Cluster-wide privileged roles: every SUPERUSER, every role with
--    BYPASSRLS, CREATEROLE or REPLICATION, classified against the two
--    groups. "platform identity shape" only means the role matches the
--    migration 014 definition; it does NOT mean the identity is approved.
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== 7. SUPERUSER / BYPASSRLS / CREATEROLE / REPLICATION roles (cluster-wide) ==='
WITH RECURSIVE
edges AS (
    SELECT DISTINCT am.roleid, am.member FROM pg_catalog.pg_auth_members am
),
grp AS (
    SELECT r.oid, r.rolname::text AS rolname FROM pg_catalog.pg_roles r
    WHERE r.rolname IN ('ai_call_app', 'ai_call_platform')
),
down(group_name, member, depth, path) AS (
    SELECT g.rolname, e.member, 1, ARRAY[g.oid, e.member]
    FROM grp g JOIN edges e ON e.roleid = g.oid
    UNION ALL
    SELECT d.group_name, e.member, d.depth + 1, d.path || e.member
    FROM down d JOIN edges e ON e.roleid = d.member
    WHERE e.member <> ALL (d.path) AND d.depth < :m1r_max_depth
),
plat AS (SELECT oid FROM grp WHERE rolname = 'ai_call_platform')
SELECT r.rolname,
       r.rolcanlogin   AS login,
       r.rolsuper      AS superuser,
       r.rolbypassrls  AS bypassrls,
       r.rolcreaterole AS createrole,
       r.rolreplication AS replication,
       CASE WHEN r.rolsuper THEN 'superuser'
            WHEN r.oid IN (SELECT member FROM down WHERE group_name = 'ai_call_app')
                 THEN 'MEMBER OF ai_call_app (see K05, K06, K16, K28)'
            WHEN r.rolcanlogin AND r.rolbypassrls
                 AND EXISTS (SELECT 1 FROM edges e WHERE e.roleid = (SELECT oid FROM plat) AND e.member = r.oid)
                 AND COALESCE(pg_catalog.pg_has_role(r.oid, (SELECT oid FROM plat), 'USAGE'), FALSE)
                 THEN 'platform identity shape (014) - owner approval still required (K26)'
            WHEN r.oid IN (SELECT member FROM down WHERE group_name = 'ai_call_platform')
                 THEN 'member of ai_call_platform, NOT the 014 identity shape (see K14)'
            ELSE 'UNRELATED to both groups - review (see K17, K19)' END AS classification
FROM pg_catalog.pg_roles r
WHERE (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolreplication) AND r.rolname NOT LIKE 'pg\_%'
ORDER BY r.rolsuper DESC, r.rolname;

-- -----------------------------------------------------------------------------
-- 8. Ownership by the groups or their transitive members.
--    Cluster-wide (visible from any database): databases, tablespaces,
--    subscriptions. CURRENT database only: relations, schemas, functions,
--    types, extensions, event triggers, publications, foreign servers,
--    foreign-data wrappers, large objects, languages, statistics objects, and
--    ownership of the current database itself. Not covered (documented in
--    K27): operators, operator classes/families, collations, conversions,
--    text-search objects, default privileges, user mappings, and every object
--    in OTHER databases (run the script once per database).
-- -----------------------------------------------------------------------------
\echo ''
\echo '=== 8. OWNERSHIP by the groups or their members (expected: none) ==='
WITH RECURSIVE
edges AS (
    SELECT DISTINCT am.roleid, am.member FROM pg_catalog.pg_auth_members am
),
grp AS (
    SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname IN ('ai_call_app', 'ai_call_platform')
),
down(member, depth, path) AS (
    SELECT e.member, 1, ARRAY[e.roleid, e.member]
    FROM edges e WHERE e.roleid IN (SELECT oid FROM grp)
    UNION ALL
    SELECT e.member, d.depth + 1, d.path || e.member
    FROM down d JOIN edges e ON e.roleid = d.member
    WHERE e.member <> ALL (d.path) AND d.depth < :m1r_max_depth
),
subjects AS (SELECT oid FROM grp UNION SELECT member FROM down)
SELECT 'cluster' AS scope, 'database' AS object_kind, pg_catalog.pg_get_userbyid(d.datdba)::text AS owner, d.datname::text AS object_name
FROM pg_catalog.pg_database d WHERE d.datdba IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'cluster', 'tablespace', pg_catalog.pg_get_userbyid(t.spcowner)::text, t.spcname::text
FROM pg_catalog.pg_tablespace t WHERE t.spcowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'cluster', 'subscription', pg_catalog.pg_get_userbyid(sb.subowner)::text, sb.subname::text
FROM pg_catalog.pg_subscription sb WHERE sb.subowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'current database owner', pg_catalog.pg_get_userbyid(d.datdba)::text, d.datname::text
FROM pg_catalog.pg_database d WHERE d.datname = current_database() AND d.datdba IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'schema', pg_catalog.pg_get_userbyid(n.nspowner)::text, n.nspname::text
FROM pg_catalog.pg_namespace n WHERE n.nspowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'relation', pg_catalog.pg_get_userbyid(c.relowner)::text, n.nspname || '.' || c.relname
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'function', pg_catalog.pg_get_userbyid(p.proowner)::text, p.oid::pg_catalog.regprocedure::text
FROM pg_catalog.pg_proc p WHERE p.proowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'type', pg_catalog.pg_get_userbyid(ty.typowner)::text, ty.oid::pg_catalog.regtype::text
FROM pg_catalog.pg_type ty WHERE ty.typowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'extension', pg_catalog.pg_get_userbyid(x.extowner)::text, x.extname::text
FROM pg_catalog.pg_extension x WHERE x.extowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'event trigger', pg_catalog.pg_get_userbyid(ev.evtowner)::text, ev.evtname::text
FROM pg_catalog.pg_event_trigger ev WHERE ev.evtowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'publication', pg_catalog.pg_get_userbyid(pb.pubowner)::text, pb.pubname::text
FROM pg_catalog.pg_publication pb WHERE pb.pubowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'foreign server', pg_catalog.pg_get_userbyid(fs.srvowner)::text, fs.srvname::text
FROM pg_catalog.pg_foreign_server fs WHERE fs.srvowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'foreign-data wrapper', pg_catalog.pg_get_userbyid(w.fdwowner)::text, w.fdwname::text
FROM pg_catalog.pg_foreign_data_wrapper w WHERE w.fdwowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'large object', pg_catalog.pg_get_userbyid(lo.lomowner)::text, lo.oid::text
FROM pg_catalog.pg_largeobject_metadata lo WHERE lo.lomowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'language', pg_catalog.pg_get_userbyid(lg.lanowner)::text, lg.lanname::text
FROM pg_catalog.pg_language lg WHERE lg.lanowner IN (SELECT oid FROM subjects)
UNION ALL
SELECT 'db ' || current_database(), 'statistics object', pg_catalog.pg_get_userbyid(sx.stxowner)::text, sx.stxname::text
FROM pg_catalog.pg_statistic_ext sx WHERE sx.stxowner IN (SELECT oid FROM subjects)
ORDER BY 1, 2, 3, 4;

WITH RECURSIVE
edges AS (
    SELECT DISTINCT am.roleid, am.member FROM pg_catalog.pg_auth_members am
),
grp AS (
    SELECT r.oid, r.rolname::text AS rolname FROM pg_catalog.pg_roles r
    WHERE r.rolname IN ('ai_call_app', 'ai_call_platform')
),
app_oid  AS (SELECT oid FROM grp WHERE rolname = 'ai_call_app'),
plat_oid AS (SELECT oid FROM grp WHERE rolname = 'ai_call_platform'),
down(group_oid, group_name, member, depth, path) AS (
    SELECT g.oid, g.rolname, e.member, 1, ARRAY[g.oid, e.member]
    FROM grp g JOIN edges e ON e.roleid = g.oid
    UNION ALL
    SELECT d.group_oid, d.group_name, e.member, d.depth + 1, d.path || e.member
    FROM down d JOIN edges e ON e.roleid = d.member
    WHERE e.member <> ALL (d.path) AND d.depth < :m1r_max_depth
),
mem AS (
    SELECT d.group_oid, d.group_name, r.oid, r.rolname::text AS rolname, r.rolsuper, r.rolbypassrls,
           r.rolcanlogin, r.rolcreaterole, r.rolreplication, r.rolinherit, pg_catalog.min(d.depth) AS min_depth
    FROM down d JOIN pg_catalog.pg_roles r ON r.oid = d.member
    GROUP BY d.group_oid, d.group_name, r.oid, r.rolname, r.rolsuper, r.rolbypassrls, r.rolcanlogin,
             r.rolcreaterole, r.rolreplication, r.rolinherit
),
subjects(oid, side) AS (
    SELECT g.oid, CASE g.rolname WHEN 'ai_call_app' THEN 'app' ELSE 'platform' END FROM grp g
    UNION
    SELECT m.oid, CASE m.group_name WHEN 'ai_call_app' THEN 'app' ELSE 'platform' END FROM mem m
),
up(start_oid, target, depth, path) AS (
    SELECT s.oid, e.roleid, 1, ARRAY[s.oid, e.roleid]
    FROM (SELECT DISTINCT oid FROM subjects) s JOIN edges e ON e.member = s.oid
    UNION ALL
    SELECT u.start_oid, e.roleid, u.depth + 1, u.path || e.roleid
    FROM up u JOIN edges e ON e.member = u.target
    WHERE e.roleid <> ALL (u.path) AND u.depth < :m1r_max_depth
),
reach AS (SELECT DISTINCT start_oid, target FROM up),
-- [rev. 4] ADMIN OPTION from the catalog: one row per (granted role, holder) with
-- admin_option = true. A subject S holds ADMIN on role R when S itself, or any
-- role in reach(S) (upward membership in any form), appears here as holder of R.
admin_grants AS (
    SELECT DISTINCT am.roleid, am.member FROM pg_catalog.pg_auth_members am WHERE am.admin_option
),
-- [updated rev. 5] K16: roles on which a CREATEROLE member of ai_call_app holds ADMIN,
-- using the SAME conservative any-path rule as acc.adm and cr.adm_* (held by the
-- member itself or by any role in its reach). From 16, CREATEROLE plus such ADMIN
-- (is_admin_of_role) lets the member take the target over - ALTER ROLE incl.
-- LOGIN/PASSWORD, ALTER ROLE ... SET, RENAME, DROP - and then use everything the
-- TARGET itself can reach (evaluated in cr_onward_eval).
cr_targets AS (
    SELECT DISTINCT m.oid AS holder, ag.roleid AS target
    FROM mem m, admin_grants ag
    WHERE m.group_name = 'ai_call_app' AND m.rolcreaterole AND NOT m.rolsuper
      AND (ag.member = m.oid
           OR ag.member IN (SELECT y5.target FROM reach y5 WHERE y5.start_oid = m.oid))
),
-- [updated rev. 5] Onward (upward) memberships of those ADMIN targets, with the same
-- cycle guard and depth limit as down/up; truncation is reported by K29.
tup(start_oid, target, depth, path) AS (
    SELECT s.target, e.roleid, 1, ARRAY[s.target, e.roleid]
    FROM (SELECT DISTINCT target FROM cr_targets) s JOIN edges e ON e.member = s.target
    UNION ALL
    SELECT u.start_oid, e.roleid, u.depth + 1, u.path || e.roleid
    FROM tup u JOIN edges e ON e.member = u.target
    WHERE e.roleid <> ALL (u.path) AND u.depth < :m1r_max_depth
),
-- L2: a path that reached the depth limit and still has an unexplored edge
-- means the traversal may be truncated (K29 -> INCOMPLETE).
truncated AS (
    SELECT EXISTS (SELECT 1 FROM down d JOIN edges e ON e.roleid = d.member
                   WHERE d.depth >= :m1r_max_depth AND e.member <> ALL (d.path))
        OR EXISTS (SELECT 1 FROM up u JOIN edges e ON e.member = u.target
                   WHERE u.depth >= :m1r_max_depth AND e.roleid <> ALL (u.path))
        -- [updated rev. 5] also the onward walk used by K16
        OR EXISTS (SELECT 1 FROM tup u JOIN edges e ON e.member = u.target
                   WHERE u.depth >= :m1r_max_depth AND e.roleid <> ALL (u.path)) AS hit
),
-- Roles owning security-relevant objects in the CURRENT database (any role).
owners(oid) AS (
    SELECT c.relowner FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_toast%'
      AND n.nspname NOT LIKE 'pg\_temp\_%'
    UNION
    SELECT n.nspowner FROM pg_catalog.pg_namespace n
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_%'
    UNION
    SELECT p.proowner FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
    UNION
    SELECT d.datdba FROM pg_catalog.pg_database d WHERE d.datname = current_database()
),
-- L7: dangerous built-in roles (data or server-file / server-program access)
-- versus less dangerous operational built-in roles.
builtin_data(rolname) AS (
    VALUES ('pg_read_all_data'), ('pg_write_all_data'), ('pg_read_server_files'),
           ('pg_write_server_files'), ('pg_execute_server_program')
),
builtin_other(rolname) AS (
    VALUES ('pg_signal_backend'), ('pg_checkpoint'), ('pg_create_subscription'), ('pg_use_reserved_connections'),
           ('pg_maintain'), ('pg_signal_autovacuum_worker'), ('pg_monitor'), ('pg_read_all_settings'),
           ('pg_read_all_stats'), ('pg_stat_scan_tables')
),
tgt AS (
    SELECT r.oid, r.rolname::text AS rolname, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolreplication,
           r.rolname IN (SELECT rolname FROM builtin_data)  AS is_builtin_data,
           r.rolname IN (SELECT rolname FROM builtin_other) AS is_builtin_other,
           r.oid IN (SELECT oid FROM owners)                AS owns_objects
    FROM pg_catalog.pg_roles r
),
acc AS (
    SELECT r.start_oid, r.target,
           pg_catalog.pg_has_role(r.start_oid, r.target, 'USAGE')                     AS inh,
           pg_catalog.pg_has_role(r.start_oid, r.target, :'m1r_set_priv')             AS can_set,
           EXISTS (SELECT 1 FROM reach y
                   WHERE y.start_oid = r.start_oid AND y.target <> r.target
                     AND pg_catalog.pg_has_role(r.start_oid, y.target, :'m1r_set_priv')
                     AND pg_catalog.pg_has_role(y.target, r.target, 'USAGE'))          AS via_set_inh,
           EXISTS (SELECT 1 FROM admin_grants ag
                   WHERE ag.roleid = r.target
                     AND (ag.member = r.start_oid
                          OR ag.member IN (SELECT y2.target FROM reach y2 WHERE y2.start_oid = r.start_oid))) AS adm
    FROM reach r
),
eval AS (
    SELECT s.side, a.start_oid, sr.rolname::text AS start_name, sr.rolsuper AS start_super,
           sr.rolbypassrls AS start_bypass, sr.rolcanlogin AS start_login,
           a.target, t.rolname AS target_name, a.inh, a.can_set, a.via_set_inh, a.adm,
           (a.inh OR a.can_set OR a.via_set_inh) AS effective,
           COALESCE(CASE s.side
                         WHEN 'app' THEN a.target = (SELECT oid FROM app_oid)
                                         OR a.target IN (SELECT oid FROM mem WHERE group_name = 'ai_call_app')
                         ELSE a.target = (SELECT oid FROM plat_oid)
                              OR a.target IN (SELECT oid FROM mem WHERE group_name = 'ai_call_platform') END,
                    FALSE) AS expected_target,
           COALESCE(s.side = 'app' AND a.target = (SELECT oid FROM plat_oid), FALSE) AS platform_from_app,
           t.rolsuper AS t_super, t.rolbypassrls AS t_bypass, t.rolcreaterole AS t_createrole,
           t.rolreplication AS t_replication,
           t.is_builtin_data, t.is_builtin_other, t.owns_objects
    FROM acc a
    JOIN subjects s            ON s.oid = a.start_oid
    JOIN pg_catalog.pg_roles sr ON sr.oid = a.start_oid
    JOIN tgt t                 ON t.oid = a.target
),
admin_reach AS (  -- M2: for ADMIN-only rows, what can the TARGET itself reach?
    SELECT e.*,
           CASE WHEN NOT e.effective AND e.adm AND NOT e.t_super THEN
                     COALESCE(pg_catalog.pg_has_role(e.target, (SELECT oid FROM plat_oid), 'USAGE'), FALSE)
                  OR COALESCE(pg_catalog.pg_has_role(e.target, (SELECT oid FROM plat_oid), :'m1r_set_priv'), FALSE)
                ELSE FALSE END                                                                        AS adm_t_reaches_platform,
           CASE WHEN NOT e.effective AND e.adm AND NOT e.t_super THEN
                EXISTS (SELECT 1 FROM tgt d
                        WHERE d.oid <> e.target
                          AND (   ((d.rolsuper OR d.rolbypassrls OR d.rolcreaterole OR d.rolreplication)
                                   AND pg_catalog.pg_has_role(e.target, d.oid, :'m1r_set_priv'))
                               OR ((d.is_builtin_data OR d.owns_objects)
                                   AND (pg_catalog.pg_has_role(e.target, d.oid, 'USAGE')
                                        OR pg_catalog.pg_has_role(e.target, d.oid, :'m1r_set_priv')))))
                ELSE FALSE END                                                                        AS adm_t_reaches_danger
    FROM eval e
),
risk AS (
    SELECT e.*,
           (e.can_set AND (e.t_super OR e.t_bypass OR e.t_createrole OR e.t_replication))           AS attr_danger,
           (e.effective AND (e.is_builtin_data OR e.owns_objects OR e.platform_from_app))            AS priv_danger,
           (NOT e.effective AND e.adm AND NOT e.t_super
                AND (e.t_bypass OR e.t_createrole OR e.t_replication OR e.is_builtin_data OR e.owns_objects
                     OR e.platform_from_app
                     OR (e.side = 'app' AND e.adm_t_reaches_platform)
                     OR e.adm_t_reaches_danger))                                                      AS admin_danger,
           (e.effective AND e.is_builtin_other)                                                      AS minor_builtin,
           CASE WHEN e.start_super  THEN 'start role is SUPERUSER'
                WHEN e.inh          THEN 'INHERIT'
                WHEN e.can_set      THEN 'SET ROLE'
                WHEN e.via_set_inh  THEN 'SET ROLE to intermediate, then INHERIT'
                WHEN e.adm          THEN 'ADMIN OPTION only (can grant membership; no privileges)'
                ELSE                     'membership only (no privileges, no SET ROLE)' END              AS access_class
    FROM admin_reach e
),
grp_access AS (   -- effective access of each member to its own group
    SELECT r.start_oid, r.side, r.effective, r.inh, r.adm, r.access_class
    FROM risk r
    WHERE (r.side = 'app' AND r.target = (SELECT oid FROM app_oid))
       OR (r.side = 'platform' AND r.target = (SELECT oid FROM plat_oid))
),
both_roles AS (
    SELECT b.oid,
           COALESCE((SELECT ga.effective FROM grp_access ga WHERE ga.start_oid = b.oid AND ga.side = 'app' LIMIT 1), FALSE)
               AS app_effective,
           COALESCE((SELECT ga.effective OR ga.adm FROM grp_access ga WHERE ga.start_oid = b.oid AND ga.side = 'platform' LIMIT 1), FALSE)
               AS platform_effective_or_admin
    FROM (SELECT oid FROM mem WHERE group_name = 'ai_call_app'
          INTERSECT SELECT oid FROM mem WHERE group_name = 'ai_call_platform') b
),
plat_logins AS (
    -- inh           = effective inheritance of ai_call_platform (what migration 014
    --                 checks at run time: pg_has_role(..., 'USAGE'));
    -- direct_inherit = the DIRECT grant carries INHERIT (README 5a requirement).
    SELECT m.oid, m.rolname, m.rolsuper, m.rolbypassrls, m.min_depth,
           COALESCE(:m1r_direct_inherit_expr, FALSE)                                                        AS direct_inherit,
           COALESCE((SELECT ga.inh FROM grp_access ga WHERE ga.start_oid = m.oid AND ga.side = 'platform' LIMIT 1), FALSE) AS inh,
           COALESCE((SELECT ga.access_class FROM grp_access ga WHERE ga.start_oid = m.oid AND ga.side = 'platform' LIMIT 1), '?') AS access_class
    FROM mem m WHERE m.group_name = 'ai_call_platform' AND m.rolcanlogin
),
-- [updated rev. 5] K16: dangerous ONWARD paths of each ADMIN target t (t's own
-- attributes/ownership are covered by cr.adm_privileged, t = ai_call_platform by
-- cr.adm_platform). Same access semantics as acc:
--   * attributes (SUPERUSER/BYPASSRLS/CREATEROLE/REPLICATION) only by SET ROLE from t;
--   * privileges / ownership / ai_call_platform by INHERIT, by SET ROLE, or by SET ROLE
--     to an intermediate role that inherits them.
-- A superuser target is excluded: altering or granting it requires a superuser.
cr_onward_eval AS (
    SELECT ct.holder, ct.target, d.oid AS danger_oid, d.rolname AS danger_name,
           d.rolsuper, d.rolbypassrls, d.rolcreaterole, d.rolreplication, d.is_builtin_data, d.owns_objects,
           COALESCE(d.oid = (SELECT oid FROM plat_oid), FALSE)                               AS is_platform,
           pg_catalog.pg_has_role(ct.target, d.oid, :'m1r_set_priv')                         AS t_can_set,
           (pg_catalog.pg_has_role(ct.target, d.oid, 'USAGE')
            OR pg_catalog.pg_has_role(ct.target, d.oid, :'m1r_set_priv')
            OR EXISTS (SELECT 1 FROM tup y
                       WHERE y.start_oid = ct.target AND y.target <> d.oid
                         AND pg_catalog.pg_has_role(ct.target, y.target, :'m1r_set_priv')
                         AND pg_catalog.pg_has_role(y.target, d.oid, 'USAGE')))               AS t_effective
    FROM cr_targets ct
    JOIN tgt t ON t.oid = ct.target
    JOIN (SELECT DISTINCT start_oid, target FROM tup) tu ON tu.start_oid = ct.target
    JOIN tgt d ON d.oid = tu.target
    WHERE NOT t.rolsuper
),
cr_onward AS (
    SELECT e.holder, e.target, e.danger_name,
           CASE WHEN e.t_can_set AND (e.rolsuper OR e.rolbypassrls OR e.rolcreaterole OR e.rolreplication)
                THEN 'SET ROLE to ' || pg_catalog.concat_ws('/',
                         CASE WHEN e.rolsuper       THEN 'SUPERUSER'   END,
                         CASE WHEN e.rolbypassrls   THEN 'BYPASSRLS'   END,
                         CASE WHEN e.rolcreaterole  THEN 'CREATEROLE'  END,
                         CASE WHEN e.rolreplication THEN 'REPLICATION' END) || ' role'
                ELSE 'privileges of ' || pg_catalog.concat_ws('/',
                         CASE WHEN e.is_builtin_data THEN 'dangerous built-in role' END,
                         CASE WHEN e.owns_objects    THEN 'object owner'            END,
                         CASE WHEN e.is_platform     THEN 'ai_call_platform'        END)
           END AS reason
    FROM cr_onward_eval e
    WHERE (COALESCE(e.t_can_set, FALSE) AND (e.rolsuper OR e.rolbypassrls OR e.rolcreaterole OR e.rolreplication))
       OR (COALESCE(e.t_effective, FALSE) AND (e.is_builtin_data OR e.owns_objects OR e.is_platform))
),
cr AS (           -- H2: members of ai_call_app with CREATEROLE (not superusers: K05)
    SELECT m.oid, m.rolname,
           -- [updated rev. 5] an ADMIN target whose own onward paths are dangerous
           EXISTS (SELECT 1 FROM cr_onward co WHERE co.holder = m.oid)                           AS adm_onward,
           -- [rev. 4] ADMIN from the catalog: held by m itself or by any role m reaches upward.
           EXISTS (SELECT 1 FROM admin_grants ag
                   WHERE ag.roleid = (SELECT oid FROM plat_oid)
                     AND (ag.member = m.oid
                          OR ag.member IN (SELECT y3.target FROM reach y3 WHERE y3.start_oid = m.oid))) AS adm_platform,
           EXISTS (SELECT 1 FROM admin_grants ag JOIN tgt t ON t.oid = ag.roleid
                   WHERE (ag.member = m.oid
                          OR ag.member IN (SELECT y4.target FROM reach y4 WHERE y4.start_oid = m.oid))
                     AND NOT t.rolsuper
                     AND (t.rolbypassrls OR t.rolreplication OR t.is_builtin_data OR t.owns_objects
                          OR COALESCE(pg_catalog.pg_has_role(t.oid, (SELECT oid FROM plat_oid), 'USAGE'), FALSE)
                          OR COALESCE(pg_catalog.pg_has_role(t.oid, (SELECT oid FROM plat_oid), :'m1r_set_priv'), FALSE)))
                                                                                                          AS adm_privileged
    FROM mem m
    WHERE m.group_name = 'ai_call_app' AND m.rolcreaterole AND NOT m.rolsuper
),
bypass_roles AS (  -- M3: every non-superuser BYPASSRLS role, classified
    SELECT r.oid, r.rolname::text AS rolname, r.rolcanlogin,
           r.oid IN (SELECT oid FROM mem WHERE group_name = 'ai_call_app')      AS app_side,
           r.oid IN (SELECT oid FROM mem WHERE group_name = 'ai_call_platform') AS platform_side
    FROM pg_catalog.pg_roles r
    WHERE r.rolbypassrls AND NOT r.rolsuper AND r.rolname NOT LIKE 'pg\_%'
),
settings AS (
    SELECT s.setrole, s.setdatabase, pg_catalog.split_part(item, '=', 1) AS name
    FROM pg_catalog.pg_db_role_setting s CROSS JOIN LATERAL pg_catalog.unnest(s.setconfig) AS item
    WHERE s.setrole = 0::oid OR s.setrole IN (SELECT oid FROM subjects)
),
srv AS (
    SELECT s.name, s.setting, s.source FROM pg_catalog.pg_settings s
    WHERE s.name IN ('row_security', 'app.current_organization_id', 'app.current_user_id')
),
owned_cluster(kind, owner_oid, objname) AS (
    SELECT 'database', d.datdba, d.datname::text FROM pg_catalog.pg_database d
    WHERE d.datdba IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'tablespace', t.spcowner, t.spcname::text FROM pg_catalog.pg_tablespace t
    WHERE t.spcowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'subscription', sb.subowner, sb.subname::text FROM pg_catalog.pg_subscription sb
    WHERE sb.subowner IN (SELECT oid FROM subjects)
),
owned_current(kind, owner_oid, objname) AS (
    SELECT 'current database', d.datdba, d.datname::text FROM pg_catalog.pg_database d
    WHERE d.datname = current_database() AND d.datdba IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'schema', n.nspowner, n.nspname::text FROM pg_catalog.pg_namespace n
    WHERE n.nspowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'relation', c.relowner, n.nspname || '.' || c.relname
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'function', p.proowner, p.oid::pg_catalog.regprocedure::text FROM pg_catalog.pg_proc p
    WHERE p.proowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'type', ty.typowner, ty.oid::pg_catalog.regtype::text FROM pg_catalog.pg_type ty
    WHERE ty.typowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'extension', x.extowner, x.extname::text FROM pg_catalog.pg_extension x
    WHERE x.extowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'event trigger', ev.evtowner, ev.evtname::text FROM pg_catalog.pg_event_trigger ev
    WHERE ev.evtowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'publication', pb.pubowner, pb.pubname::text FROM pg_catalog.pg_publication pb
    WHERE pb.pubowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'foreign server', fs.srvowner, fs.srvname::text FROM pg_catalog.pg_foreign_server fs
    WHERE fs.srvowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'foreign-data wrapper', w.fdwowner, w.fdwname::text FROM pg_catalog.pg_foreign_data_wrapper w
    WHERE w.fdwowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'large object', lo.lomowner, lo.oid::text FROM pg_catalog.pg_largeobject_metadata lo
    WHERE lo.lomowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'language', lg.lanowner, lg.lanname::text FROM pg_catalog.pg_language lg
    WHERE lg.lanowner IN (SELECT oid FROM subjects)
    UNION ALL
    SELECT 'statistics object', sx.stxowner, sx.stxname::text FROM pg_catalog.pg_statistic_ext sx
    WHERE sx.stxowner IN (SELECT oid FROM subjects)
),
checks(id, status, descr, detail) AS (
    VALUES
    -- ---- group roles -------------------------------------------------------
    ('K01', CASE WHEN EXISTS (SELECT 1 FROM app_oid)  THEN 'SAFE' ELSE 'INCOMPLETE' END,
        'ai_call_app exists (created by migration 012); if missing, every membership check is vacuous -> INCOMPLETE', NULL::text),
    ('K02', CASE WHEN EXISTS (SELECT 1 FROM plat_oid) THEN 'SAFE' ELSE 'INCOMPLETE' END,
        'ai_call_platform exists (created by migration 012); if missing, every membership check is vacuous -> INCOMPLETE', NULL),
    ('K03', CASE WHEN NOT EXISTS (SELECT 1 FROM app_oid) THEN 'INCOMPLETE'
                 WHEN (SELECT NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
                       FROM pg_catalog.pg_roles WHERE rolname = 'ai_call_app') THEN 'SAFE' ELSE 'UNSAFE' END,
        'ai_call_app is NOLOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB, NOREPLICATION',
        (SELECT format('login=%s superuser=%s bypassrls=%s createrole=%s createdb=%s replication=%s',
                       rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication)
         FROM pg_catalog.pg_roles WHERE rolname = 'ai_call_app')),
    ('K04', CASE WHEN NOT EXISTS (SELECT 1 FROM plat_oid) THEN 'INCOMPLETE'
                 WHEN (SELECT NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
                       FROM pg_catalog.pg_roles WHERE rolname = 'ai_call_platform') THEN 'SAFE' ELSE 'UNSAFE' END,
        'ai_call_platform is NOLOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB, NOREPLICATION',
        (SELECT format('login=%s superuser=%s bypassrls=%s createrole=%s createdb=%s replication=%s',
                       rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication)
         FROM pg_catalog.pg_roles WHERE rolname = 'ai_call_platform')),
    -- ---- tenant side -------------------------------------------------------
    ('K05', CASE WHEN EXISTS (SELECT 1 FROM mem WHERE group_name = 'ai_call_app' AND rolsuper) THEN 'UNSAFE' ELSE 'SAFE' END,
        'no direct or transitive member of ai_call_app is SUPERUSER',
        (SELECT pg_catalog.string_agg(rolname, ', ' ORDER BY rolname) FROM mem WHERE group_name = 'ai_call_app' AND rolsuper)),
    ('K06', CASE WHEN EXISTS (SELECT 1 FROM risk WHERE side = 'app' AND start_bypass AND NOT start_super
                              AND target = (SELECT oid FROM app_oid) AND effective) THEN 'UNSAFE'
                 WHEN EXISTS (SELECT 1 FROM mem WHERE group_name = 'ai_call_app' AND rolbypassrls AND NOT rolsuper) THEN 'REVIEW'
                 ELSE 'SAFE' END,
        'no member of ai_call_app has BYPASSRLS together with effective app access (UNSAFE); BYPASSRLS members with only ADMIN/membership are REVIEW',
        (SELECT pg_catalog.string_agg(format('%s [%s]', start_name, access_class), ', ' ORDER BY start_name)
         FROM risk WHERE side = 'app' AND start_bypass AND NOT start_super AND target = (SELECT oid FROM app_oid))),
    ('K07', CASE WHEN NOT EXISTS (SELECT 1 FROM app_oid) OR NOT EXISTS (SELECT 1 FROM plat_oid) THEN 'INCOMPLETE'
                 WHEN EXISTS (SELECT 1 FROM mem WHERE group_name = 'ai_call_platform' AND oid = (SELECT oid FROM app_oid))
                      OR pg_catalog.pg_has_role('ai_call_app', 'ai_call_platform', 'MEMBER') THEN 'UNSAFE' ELSE 'SAFE' END,
        'ai_call_app is not a member of ai_call_platform in any form (every tenant login would share it)',
        (SELECT access_class FROM risk WHERE start_oid = (SELECT oid FROM app_oid) AND target = (SELECT oid FROM plat_oid) LIMIT 1)),
    ('K08', CASE WHEN NOT EXISTS (SELECT 1 FROM app_oid) OR NOT EXISTS (SELECT 1 FROM plat_oid) THEN 'INCOMPLETE'
                 WHEN EXISTS (SELECT 1 FROM mem WHERE group_name = 'ai_call_app' AND oid = (SELECT oid FROM plat_oid))
                      OR pg_catalog.pg_has_role('ai_call_platform', 'ai_call_app', 'MEMBER') THEN 'REVIEW' ELSE 'SAFE' END,
        'ai_call_platform is not a member of ai_call_app (nesting is not part of the documented design)',
        NULL),
    ('K09', CASE WHEN EXISTS (SELECT 1 FROM both_roles WHERE app_effective AND platform_effective_or_admin) THEN 'UNSAFE'
                 WHEN EXISTS (SELECT 1 FROM both_roles) THEN 'REVIEW' ELSE 'SAFE' END,
        'no role has effective app access AND effective or ADMIN access to ai_call_platform (UNSAFE); other dual membership is REVIEW',
        (SELECT pg_catalog.string_agg(format('%s(app_effective=%s platform_effective_or_admin=%s)',
                                             r.rolname, b.app_effective, b.platform_effective_or_admin), ', ' ORDER BY r.rolname)
         FROM both_roles b JOIN pg_catalog.pg_roles r ON r.oid = b.oid)),
    ('K10', CASE WHEN EXISTS (SELECT 1 FROM risk WHERE start_oid = (SELECT oid FROM app_oid) AND side = 'app'
                              AND (attr_danger OR priv_danger OR admin_danger)) THEN 'UNSAFE'
                 WHEN EXISTS (SELECT 1 FROM risk WHERE start_oid IN (SELECT oid FROM grp) AND NOT expected_target) THEN 'REVIEW'
                 ELSE 'SAFE' END,
        'the group roles themselves belong to no other role (upward memberships of ai_call_app / ai_call_platform)',
        (SELECT pg_catalog.string_agg(DISTINCT format('%s -> %s [%s]', start_name, target_name, access_class), '; ')
         FROM risk WHERE start_oid IN (SELECT oid FROM grp) AND NOT expected_target)),
    ('K11', CASE WHEN EXISTS (SELECT 1 FROM risk WHERE side = 'app' AND start_oid NOT IN (SELECT oid FROM grp)
                              AND NOT start_super AND (attr_danger OR priv_danger)) THEN 'UNSAFE'
                 WHEN EXISTS (SELECT 1 FROM risk WHERE side = 'app' AND start_oid NOT IN (SELECT oid FROM grp)
                              AND NOT start_super AND effective AND NOT expected_target) THEN 'REVIEW'
                 ELSE 'SAFE' END,
        'app-side members cannot reach SUPERUSER/BYPASSRLS/CREATEROLE/REPLICATION (by SET ROLE) or dangerous built-in roles, object owners or ai_call_platform (by INHERIT/SET ROLE/intermediate); object owners are only known for the connected database (see K24)',
        (SELECT pg_catalog.string_agg(DISTINCT format('%s -> %s [%s]%s', start_name, target_name, access_class,
                    CASE WHEN attr_danger OR priv_danger THEN ' DANGEROUS' ELSE '' END), '; ')
         FROM risk WHERE side = 'app' AND start_oid NOT IN (SELECT oid FROM grp)
                    AND NOT start_super AND effective AND NOT expected_target)),
    ('K12', CASE WHEN EXISTS (SELECT 1 FROM risk WHERE side = 'app' AND NOT start_super AND admin_danger) THEN 'UNSAFE'
                 WHEN EXISTS (SELECT 1 FROM risk WHERE side = 'app' AND NOT start_super AND NOT effective AND adm
                              AND NOT expected_target) THEN 'REVIEW'
                 ELSE 'SAFE' END,
        'app-side roles hold no ADMIN-only membership in a role that is dangerous or that itself reaches ai_call_platform or a dangerous role (ADMIN gives no privileges itself but allows granting that membership)',
        (SELECT pg_catalog.string_agg(DISTINCT format('%s admin of %s [ADMIN OPTION only]%s%s%s', start_name, target_name,
                    CASE WHEN adm_t_reaches_platform THEN ' target reaches ai_call_platform;' ELSE '' END,
                    CASE WHEN adm_t_reaches_danger THEN ' target reaches a dangerous role;' ELSE '' END,
                    CASE WHEN admin_danger THEN ' DANGEROUS' ELSE '' END), '; ')
         FROM risk WHERE side = 'app' AND NOT start_super AND NOT effective AND adm AND NOT expected_target)),
    ('K13', CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am
                              WHERE am.roleid IN (SELECT oid FROM subjects) AND am.admin_option)
                 THEN 'REVIEW' ELSE 'SAFE' END,
        'no grant of the groups (or of roles inside them) carries ADMIN OPTION (holder can grant that membership to other roles)',
        (SELECT pg_catalog.string_agg(DISTINCT m.rolname || ' admin of ' || g.rolname, ', ')
         FROM pg_catalog.pg_auth_members am
         JOIN pg_catalog.pg_roles g ON g.oid = am.roleid JOIN pg_catalog.pg_roles m ON m.oid = am.member
         WHERE am.roleid IN (SELECT oid FROM subjects) AND am.admin_option)),
    -- ---- platform side -----------------------------------------------------
    -- K14: a SUPERUSER login is never an acceptable platform login. README 5a
    -- defines the platform login as LOGIN BYPASSRLS INHERIT IN ROLE ai_call_platform,
    -- and README 5a/11 forbid application connections as postgres or with superuser
    -- credentials -> UNSAFE. All other logins must have BYPASSRLS, a DIRECT grant
    -- WITH INHERIT (direct_inherit) AND effective inheritance (inh) to be SAFE.
    ('K14', CASE WHEN NOT EXISTS (SELECT 1 FROM plat_logins) THEN 'INFO'
                 WHEN EXISTS (SELECT 1 FROM plat_logins WHERE rolsuper) THEN 'UNSAFE'
                 WHEN NOT EXISTS (SELECT 1 FROM plat_logins
                                  WHERE NOT (rolbypassrls AND direct_inherit AND inh)) THEN 'SAFE'
                 ELSE 'REVIEW' END,
        'every LOGIN member of ai_call_platform is a dedicated NON-superuser login with BYPASSRLS on itself and a DIRECT grant '
        'WITH INHERIT (README 5a). A SUPERUSER platform login is UNSAFE (README 5a/11: never connect as postgres or with superuser '
        'credentials). Migration 014 at run time only requires effective inheritance (pg_has_role USAGE): a login with inherits=true '
        'but direct_inherit=false is treated as platform by 014 yet fails the README requirement -> REVIEW. Shape only, not approval',
        (SELECT COALESCE(pg_catalog.string_agg(
                    format('%s(depth=%s superuser=%s bypassrls=%s direct_inherit=%s inherits=%s access=%s)%s',
                           rolname, min_depth, rolsuper, rolbypassrls, direct_inherit, inh, access_class,
                           CASE WHEN rolsuper
                                THEN ' UNSAFE: SUPERUSER must not be the platform login'
                                WHEN NOT (rolbypassrls AND direct_inherit AND inh)
                                THEN ' REVIEW: ' || pg_catalog.concat_ws(', ',
                                         CASE WHEN NOT rolbypassrls  THEN 'no BYPASSRLS on the login' END,
                                         CASE WHEN NOT direct_inherit THEN 'direct grant lacks INHERIT (or no direct grant)' END,
                                         CASE WHEN NOT inh           THEN 'does not inherit ai_call_platform' END)
                                ELSE '' END),
                    ', ' ORDER BY rolname),
                         'no platform LOGIN role exists yet')
         FROM plat_logins)),
    ('K15', CASE WHEN EXISTS (SELECT 1 FROM mem WHERE oid NOT IN (SELECT oid FROM grp)
                              AND (min_depth > 1 OR NOT rolcanlogin)) THEN 'REVIEW' ELSE 'SAFE' END,
        'no nested membership: no NOLOGIN role inside either group and no LOGIN role reaching a group only through another role',
        (SELECT pg_catalog.string_agg(format('%s <- %s(depth=%s login=%s)', group_name, rolname, min_depth, rolcanlogin),
                                      ', ' ORDER BY group_name, rolname)
         FROM mem WHERE oid NOT IN (SELECT oid FROM grp) AND (min_depth > 1 OR NOT rolcanlogin))),
    ('K16', CASE WHEN NOT EXISTS (SELECT 1 FROM cr) THEN 'SAFE'
                 WHEN :'m1r_pg16' = 'false' THEN 'UNSAFE'
                 WHEN EXISTS (SELECT 1 FROM cr WHERE adm_platform OR adm_privileged OR adm_onward) THEN 'UNSAFE'
                 ELSE 'REVIEW' END,
        'no member of ai_call_app has CREATEROLE (before 16: may grant ANY non-superuser role incl. ai_call_platform and '
        'alter any non-superuser, non-replication role incl. its password; 16+: CREATEROLE plus ADMIN on a role (any '
        'membership path) allows ALTER incl. password, ALTER ROLE SET, RENAME and DROP of that role, so the role and its '
        'own onward paths are evaluated)',
        (SELECT pg_catalog.string_agg(format('%s(can grant ai_call_platform=%s, ADMIN on other privileged role=%s, '
                                             'ADMIN target with dangerous onward path=%s)', cr.rolname,
                    CASE WHEN :'m1r_pg16' = 'false' THEN 'yes (pre-16 CREATEROLE)' ELSE cr.adm_platform::text END,
                    CASE WHEN :'m1r_pg16' = 'false' THEN 'yes (pre-16 CREATEROLE)' ELSE cr.adm_privileged::text END,
                    COALESCE((SELECT pg_catalog.string_agg(DISTINCT format('%s -> %s [%s]',
                                         pg_catalog.pg_get_userbyid(co.target), co.danger_name, co.reason), '; ')
        
                              FROM cr_onward co WHERE co.holder = cr.oid), 'none')),
                    ', ' ORDER BY cr.rolname)
         FROM cr)),
    ('K17', CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
                              WHERE r.rolcreaterole AND NOT r.rolsuper AND r.rolname NOT LIKE 'pg\_%'
                                AND r.oid NOT IN (SELECT oid FROM mem WHERE group_name = 'ai_call_app'))
                 THEN 'REVIEW' ELSE 'SAFE' END,
        'server-wide: other non-superuser CREATEROLE roles (not app logins; listed for review, not equivalent to K16)',
        (SELECT pg_catalog.string_agg(r.rolname::text, ', ' ORDER BY r.rolname) FROM pg_catalog.pg_roles r
         WHERE r.rolcreaterole AND NOT r.rolsuper AND r.rolname NOT LIKE 'pg\_%'
           AND r.oid NOT IN (SELECT oid FROM mem WHERE group_name = 'ai_call_app'))),
    -- K18: BYPASSRLS gained by SET ROLE counts only when the starting role does NOT
    -- already have BYPASSRLS itself (a platform login that already bypasses RLS
    -- gains nothing by switching to another BYPASSRLS role). This catches e.g. a
    -- non-BYPASSRLS platform member or intermediate role that can SET ROLE to a
    -- BYPASSRLS platform login (an "expected" target, so not caught by the
    -- unexpected-role term).
    ('K18', CASE WHEN EXISTS (SELECT 1 FROM risk WHERE side = 'platform' AND start_oid NOT IN (SELECT oid FROM grp)
                              AND NOT start_super
                              AND ((can_set AND (t_super OR t_createrole OR t_replication))
                                   OR (can_set AND t_bypass AND NOT start_bypass)
                                   OR priv_danger OR admin_danger
                                   OR minor_builtin OR (effective AND NOT expected_target)))
                 THEN 'REVIEW' ELSE 'SAFE' END,
        'platform-side members reach no SUPERUSER/CREATEROLE/REPLICATION role, gain no BYPASSRLS they lack by SET ROLE, and reach no '
        'dangerous built-in role, object owner or unexpected role',
        (SELECT pg_catalog.string_agg(DISTINCT format('%s -> %s [%s] reason: %s', start_name, target_name, access_class,
                    pg_catalog.concat_ws(', ',
                        CASE WHEN can_set AND t_super                    THEN 'SET ROLE to SUPERUSER' END,
                        CASE WHEN can_set AND t_createrole               THEN 'SET ROLE to CREATEROLE' END,
                        CASE WHEN can_set AND t_replication              THEN 'SET ROLE to REPLICATION' END,
                        CASE WHEN can_set AND t_bypass AND NOT start_bypass THEN 'gains BYPASSRLS by SET ROLE' END,
                        CASE WHEN priv_danger                            THEN 'dangerous privileges or ownership' END,
                        CASE WHEN admin_danger                           THEN 'ADMIN OPTION on a dangerous role' END,
                        CASE WHEN minor_builtin                          THEN 'operational built-in role' END,
                        CASE WHEN effective AND NOT expected_target      THEN 'unexpected role' END)), '; ')
         FROM risk WHERE side = 'platform' AND start_oid NOT IN (SELECT oid FROM grp) AND NOT start_super
                    AND ((can_set AND (t_super OR t_createrole OR t_replication))
                         OR (can_set AND t_bypass AND NOT start_bypass)
                         OR priv_danger OR admin_danger
                         OR minor_builtin OR (effective AND NOT expected_target)))),
    ('K19', CASE WHEN EXISTS (SELECT 1 FROM bypass_roles WHERE NOT app_side AND NOT platform_side) THEN 'REVIEW' ELSE 'SAFE' END,
        'no BYPASSRLS role outside both groups (BYPASSRLS alone never makes a role an approved platform identity)',
        (SELECT pg_catalog.string_agg(format('%s(login=%s)', rolname, rolcanlogin), ', ' ORDER BY rolname)
         FROM bypass_roles WHERE NOT app_side AND NOT platform_side)),
    -- ---- settings ----------------------------------------------------------
    ('K20', CASE WHEN EXISTS (SELECT 1 FROM settings st
                              WHERE st.name IN ('app.current_organization_id', 'app.current_user_id')
                                AND (st.setrole = 0::oid
                                     OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.oid = st.setrole AND r.rolcanlogin)))
                 THEN 'UNSAFE'
                 WHEN EXISTS (SELECT 1 FROM settings WHERE name IN ('app.current_organization_id', 'app.current_user_id'))
                 THEN 'REVIEW' ELSE 'SAFE' END,
        'no role-level / database-level default presets app.current_organization_id or app.current_user_id',
        (SELECT pg_catalog.string_agg(format('%s for role %s in db %s', st.name,
                    COALESCE(pg_catalog.pg_get_userbyid(NULLIF(st.setrole, 0::oid))::text, '(all)'),
                    COALESCE((SELECT d.datname::text FROM pg_catalog.pg_database d WHERE d.oid = st.setdatabase), '(all)')), ', ')
         FROM settings st WHERE st.name IN ('app.current_organization_id', 'app.current_user_id'))),
    ('K21', CASE WHEN EXISTS (SELECT 1 FROM settings WHERE name IN ('row_security', 'search_path', 'role', 'session_authorization'))
                 THEN 'REVIEW' ELSE 'SAFE' END,
        'no role-level / database-level row_security, search_path, role or session_authorization override',
        (SELECT pg_catalog.string_agg(DISTINCT name, ', ') FROM settings
         WHERE name IN ('row_security', 'search_path', 'role', 'session_authorization'))),
    ('K22', CASE WHEN EXISTS (SELECT 1 FROM srv WHERE name IN ('app.current_organization_id', 'app.current_user_id')
                              AND COALESCE(setting, '') <> ''
                              AND source IN ('configuration file', 'command line', 'environment variable',
                                             'override', 'global', 'database'))
                      OR :m1r_file_appctx
                 THEN 'UNSAFE'
                 WHEN :'m1r_can_file' = 'false'
                      OR EXISTS (SELECT 1 FROM srv WHERE name = 'row_security' AND setting <> 'on' AND source <> 'default')
                      OR EXISTS (SELECT 1 FROM srv WHERE name IN ('app.current_organization_id', 'app.current_user_id')
                                 AND COALESCE(setting, '') <> '')
                 THEN 'REVIEW' ELSE 'SAFE' END,
        'server-wide: no configuration-file / command-line / database preset of the tenant context; row_security not disabled server-wide',
        COALESCE((SELECT pg_catalog.string_agg(format('%s source=%s', name, source), ', ' ORDER BY name) FROM srv
                  WHERE source <> 'default'), 'no non-default source')
        || CASE WHEN :'m1r_can_file' = 'false'
                THEN ' (pg_file_settings not readable: config files not checked)' ELSE '' END),
    -- ---- ownership ---------------------------------------------------------
    ('K23', CASE WHEN EXISTS (SELECT 1 FROM owned_cluster) THEN 'REVIEW' ELSE 'SAFE' END,
        'cluster-wide: no database, tablespace or subscription is owned by the groups or their members',
        (SELECT pg_catalog.string_agg(format('%s %s (owner %s)', kind, objname, pg_catalog.pg_get_userbyid(owner_oid)), ', ')
         FROM owned_cluster)),
    -- H2: project-object ownership can only be inspected in ai_call_m1_scratch, and
    -- only if the project tables exist there. Anywhere else it is INCOMPLETE,
    -- never SAFE (an ownership finding in the connected database is still UNSAFE).
    ('K24', CASE WHEN EXISTS (SELECT 1 FROM owned_current) THEN 'UNSAFE'
                 WHEN current_database() <> 'ai_call_m1_scratch' THEN 'INCOMPLETE'
                 WHEN pg_catalog.to_regclass('public.users') IS NULL
                      OR pg_catalog.to_regclass('public.organizations') IS NULL
                      OR pg_catalog.to_regclass('public.employees') IS NULL THEN 'INCOMPLETE'
                 ELSE 'SAFE' END,
        format('project-object ownership (connected database: %s): no schema, relation, function, type, extension, event trigger, '
               'publication, foreign server/wrapper, large object, language, statistics object or the database itself is owned '
               'by the groups or their members', current_database()),
        COALESCE((SELECT pg_catalog.string_agg(format('%s %s (owner %s)', kind, objname, pg_catalog.pg_get_userbyid(owner_oid)), ', ')
                  FROM owned_current) || '; ', '')
        || CASE WHEN current_database() <> 'ai_call_m1_scratch'
                THEN 'NOT INSPECTED for the project: connected to ' || current_database()
                     || ', run again connected to ai_call_m1_scratch (owner-based escalation in K10-K12/K18 is also only evaluated there)'
                WHEN pg_catalog.to_regclass('public.users') IS NULL
                      OR pg_catalog.to_regclass('public.organizations') IS NULL
                      OR pg_catalog.to_regclass('public.employees') IS NULL
                THEN 'NOT INSPECTED: project tables are missing in ai_call_m1_scratch (migrations 001-014 not applied?)'
                ELSE 'project database inspected' END),
    -- ---- information -------------------------------------------------------
    ('K25', 'INFO', 'LOGIN roles that are members of ai_call_app, with effective access (owner must confirm each is an approved app login)',
        (SELECT COALESCE(pg_catalog.string_agg(format('%s(depth %s, %s)', m.rolname, m.min_depth,
                    COALESCE((SELECT ga.access_class FROM grp_access ga WHERE ga.start_oid = m.oid AND ga.side = 'app' LIMIT 1), '?')),
                    ', ' ORDER BY m.rolname), 'none')
         FROM mem m WHERE m.group_name = 'ai_call_app' AND m.rolcanlogin)),
    ('K26', 'INFO', 'LOGIN roles that are members of ai_call_platform, with effective access (owner must confirm each is an approved platform identity)',
        (SELECT COALESCE(pg_catalog.string_agg(format('%s(depth %s, %s)', rolname, min_depth, access_class), ', ' ORDER BY rolname), 'none')
         FROM plat_logins)),
    ('K27', 'INFO', 'ownership categories NOT covered by this script',
        'operators, operator classes/families, collations, conversions, text-search objects, default privileges (pg_default_acl), '
        'user mappings, and all objects in databases other than the connected one'),
    -- ---- H1: REPLICATION on the login role itself --------------------------
    ('K28', CASE WHEN EXISTS (SELECT 1 FROM mem WHERE group_name = 'ai_call_app' AND rolcanlogin
                              AND rolreplication AND NOT rolsuper) THEN 'UNSAFE'
                 WHEN EXISTS (SELECT 1 FROM mem WHERE group_name = 'ai_call_platform' AND rolcanlogin
                              AND rolreplication AND NOT rolsuper) THEN 'REVIEW'
                 ELSE 'SAFE' END,
        'no LOGIN member of ai_call_app has REPLICATION (UNSAFE: a replication connection can copy all data and bypasses RLS); '
        'platform-side REPLICATION logins are REVIEW (not needed by the documented design). Checked on the login role itself: '
        'REPLICATION is never inherited (reaching a REPLICATION role by SET ROLE is covered by K11/K18)',
        (SELECT pg_catalog.string_agg(format('%s(%s)', rolname, group_name), ', ' ORDER BY group_name, rolname)
         FROM mem WHERE rolcanlogin AND rolreplication AND NOT rolsuper)),
    -- ---- L2: graph completeness --------------------------------------------
    ('K29', CASE WHEN (SELECT hit FROM truncated) THEN 'INCOMPLETE' ELSE 'SAFE' END,
        format('membership graph fully traversed: no path reached the depth limit of %s with edges left unexplored', :m1r_max_depth),
        CASE WHEN (SELECT hit FROM truncated)
             THEN 'depth limit reached: memberships beyond it were NOT inspected; every other result may be incomplete'
             ELSE NULL END),
    -- ---- M3: scope ---------------------------------------------------------
    ('K30', 'INFO', 'SCOPE: a clean result covers ONLY the role-membership and role-attribute paths checked here',
        'NOT proven: absence of dangerous direct object grants (incl. on roles/permissions/role_permissions), PUBLIC grants, '
        'function EXECUTE privileges, default privileges; safety of the backend login unless it is listed in K25/K26 and '
        'confirmed by the owner. This is not a complete database security approval')
)
SELECT count(*)                                                                    AS m1r_total,
       count(*) FILTER (WHERE status = 'UNSAFE')                                   AS m1r_unsafe,
       count(*) FILTER (WHERE status = 'INCOMPLETE')                               AS m1r_incomplete,
       count(*) FILTER (WHERE status = 'REVIEW')                                   AS m1r_review,
       CASE WHEN count(*) FILTER (WHERE status = 'UNSAFE') > 0 THEN 'true' ELSE 'false' END     AS m1r_any_unsafe,
       CASE WHEN count(*) FILTER (WHERE status = 'INCOMPLETE') > 0 THEN 'true' ELSE 'false' END AS m1r_any_incomplete,
       CASE WHEN count(*) FILTER (WHERE status IN ('UNSAFE', 'INCOMPLETE')) > 0
              OR count(*) <> :m1r_expected_checks
              OR count(*) FILTER (WHERE status IS NULL
                                     OR status NOT IN ('SAFE', 'REVIEW', 'INFO', 'UNSAFE', 'INCOMPLETE')) > 0
            THEN 'true' ELSE 'false' END                                           AS m1r_gate_fail,
       CASE WHEN count(*) <> :m1r_expected_checks THEN 'false' ELSE 'true' END     AS m1r_count_ok,
       pg_catalog.string_agg(
           format('%-10s  %s  %s%s', COALESCE(status, 'NULL'), id, descr, CASE WHEN detail IS NULL THEN '' ELSE ': ' || detail END),
           E'\n' ORDER BY id)                                                       AS m1r_report
FROM checks
\gset

ROLLBACK;

\echo ''
\echo '=== 9. RISK EVALUATION (SAFE / UNSAFE / INCOMPLETE / REVIEW / INFO) ==='
\echo :m1r_report
\echo ''
\echo 'Checks:' :m1r_total '(expected' :m1r_expected_checks ')  UNSAFE:' :m1r_unsafe '  INCOMPLETE:' :m1r_incomplete '  REVIEW:' :m1r_review
\echo 'Database inspected for project-object ownership (K24):' :m1r_db
\echo ''
\echo 'SCOPE: a clean result covers ONLY the role-membership and role-attribute escalation paths checked here.'
\echo 'It does NOT prove the absence of dangerous direct object grants, PUBLIC grants, function EXECUTE privileges'
\echo 'or default privileges, and it does NOT prove the backend login is safe unless that login appears in K25/K26'
\echo 'and is confirmed by the owner. It is NOT a complete database security approval.'
\echo ''

\if :m1r_count_ok
\else
\echo 'M1R RESULT: unexpected number of checks - the script was altered or is incomplete. Do not rely on this output.'
\endif

\if :m1r_any_unsafe
\echo 'M1R RESULT: UNSAFE finding(s) - an escalation or RLS-bypass path was found. Do NOT run M1_verify.sql; report this output to the owner.'
\endif

\if :m1r_any_incomplete
\echo 'M1R RESULT: INCOMPLETE - the inspection could not be completed (missing group role, depth limit reached, or'
\echo '            project-object ownership not inspectable in this database). This is NOT an approval.'
\echo '            The postgres run always ends here because of K24; the ai_call_m1_scratch run is the one that can pass.'
\endif

\if :m1r_gate_fail
\echo 'M1R RESULT: NOT PASSED (exit code 3).'
SELECT 1 / 0 AS m1r_gate_stop;
\else
\echo 'M1R RESULT: covered checks passed (no UNSAFE, no INCOMPLETE). Review every REVIEW and INFO line and the SCOPE note above;'
\echo '            this is not a complete database security approval.'
\endif
