-- =============================================================================
-- M1R_preflight.sql  -  revised M1 (non-superuser) PREFLIGHT, read-only  (rev. 1)
--
-- STATUS: proposed, NOT executed. Run only manually, after explicit owner
-- approval. Preparing this file does not authorize running it.
--
-- Purpose: decide whether the revised M1 scratch validation can start WITHOUT
-- any superuser connection. It checks that the session is an existing,
-- independently authorized NON-superuser provisioning account with LOGIN,
-- CREATEROLE, CREATEDB and BYPASSRLS, that the group roles ai_call_app and
-- ai_call_platform exist with safe attributes, and that no scratch role or
-- scratch database exists yet.
--
-- If a requirement is missing the result is BLOCKED. A superuser session is
-- always BLOCKED. Never use postgres or any other superuser as a workaround.
--
-- Read-only by construction: SELECT statements on system catalogs inside
-- BEGIN READ ONLY ... ROLLBACK, plus psql meta-commands. Nothing is created,
-- granted or changed. No password or secret is read or shown.
--
-- Run (psql 10+), connected ONLY to the postgres maintenance database, as the
-- provisioning account (psql prompts for its password; never put it in files):
--   psql -X -v ON_ERROR_STOP=1 -h localhost -p 5432 -U <provisioning_account> -d postgres -f database/M1R_preflight.sql
--
-- Exit code 0 = READY. Exit code 3 = BLOCKED, wrong database, superuser
-- session, or an error.
-- =============================================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\pset footer off
\pset null '(null)'

-- -----------------------------------------------------------------------------
-- Guards (evaluated before anything else)
-- -----------------------------------------------------------------------------
SELECT pg_catalog.current_database() AS m1p_db,
       session_user                  AS m1p_runner,
       CASE WHEN pg_catalog.current_database() = 'postgres' THEN 'true' ELSE 'false' END AS m1p_db_ok,
       CASE WHEN COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = session_user), TRUE)
              OR COALESCE((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), TRUE)
            THEN 'true' ELSE 'false' END AS m1p_is_superuser
\gset

\if :m1p_is_superuser
\echo 'M1R PREFLIGHT RESULT: BLOCKED - this session is a SUPERUSER.'
\echo 'Superuser connections are prohibited for M1. Do NOT use postgres or any other superuser as a workaround.'
SELECT 1 / 0 AS m1p_stop;
\endif

\if :m1p_db_ok
\else
\echo 'M1R PREFLIGHT RESULT: BLOCKED - connect to the postgres maintenance database only (connected to' :m1p_db ').'
SELECT 1 / 0 AS m1p_stop;
\endif

\set m1p_expected_checks 15

BEGIN READ ONLY;

WITH
me AS (
    SELECT r.oid, r.rolname, r.rolcanlogin, r.rolsuper, r.rolcreaterole, r.rolcreatedb,
           r.rolbypassrls, r.rolreplication
    FROM pg_catalog.pg_roles r
    WHERE r.rolname = session_user
),
grp(rolname) AS (VALUES ('ai_call_app'), ('ai_call_platform')),
grp_state AS (
    SELECT g.rolname,
           r.oid IS NOT NULL AS present,
           COALESCE(NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole
                         OR r.rolcreatedb OR r.rolreplication), FALSE) AS safe,
           r.oid
    FROM grp g LEFT JOIN pg_catalog.pg_roles r ON r.rolname = g.rolname
),
scratch_roles(rolname) AS (
    VALUES ('m1s_migrator'), ('m1s_lookup_owner'), ('m1s_tester'), ('m1s_auditor')
),
checks(id, status, descr, detail) AS (
    VALUES
    ('P01', CASE WHEN session_user = current_user THEN 'PASS' ELSE 'BLOCKED' END,
        'not running under SET ROLE (current_user = session_user)', NULL::text),
    ('P02', CASE WHEN (SELECT rolcanlogin FROM me) THEN 'PASS' ELSE 'BLOCKED' END,
        'provisioning account has LOGIN', (SELECT rolname::text FROM me)),
    ('P03', CASE WHEN NOT (SELECT rolsuper FROM me)
                  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles s
                                  WHERE s.rolsuper AND s.rolname <> session_user
                                    AND pg_catalog.pg_has_role(session_user, s.oid, 'MEMBER'))
             THEN 'PASS' ELSE 'BLOCKED' END,
        'provisioning account is NOT a superuser and cannot reach a superuser role through membership', NULL),
    ('P04', CASE WHEN (SELECT rolcreaterole FROM me) THEN 'PASS' ELSE 'BLOCKED' END,
        'provisioning account has CREATEROLE', NULL),
    ('P05', CASE WHEN (SELECT rolcreatedb FROM me) THEN 'PASS' ELSE 'BLOCKED' END,
        'provisioning account has CREATEDB', NULL),
    ('P06', CASE WHEN (SELECT rolbypassrls FROM me) THEN 'PASS' ELSE 'BLOCKED' END,
        'provisioning account has BYPASSRLS (needed only to create the BYPASSRLS lookup owner)', NULL),
    ('P07', CASE WHEN NOT (SELECT rolreplication FROM me) THEN 'PASS' ELSE 'REVIEW' END,
        'provisioning account does not have REPLICATION (not needed by M1)', NULL),
    ('P08', CASE WHEN pg_catalog.current_setting('server_version_num')::int BETWEEN 180000 AND 189999
                 THEN 'PASS' ELSE 'BLOCKED' END,
        'server is PostgreSQL 18 (design verified against 18.6)', pg_catalog.current_setting('server_version')),
    ('P09', CASE WHEN (SELECT present AND safe FROM grp_state WHERE rolname = 'ai_call_app')
                 THEN 'PASS' ELSE 'BLOCKED' END,
        'ai_call_app exists and is NOLOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB, NOREPLICATION', NULL),
    ('P10', CASE WHEN (SELECT present AND safe FROM grp_state WHERE rolname = 'ai_call_platform')
                 THEN 'PASS' ELSE 'BLOCKED' END,
        'ai_call_platform exists and is NOLOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB, NOREPLICATION', NULL),
    ('P11', CASE WHEN NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r JOIN scratch_roles s ON s.rolname = r.rolname)
                 THEN 'PASS' ELSE 'BLOCKED' END,
        'no scratch role exists yet (m1s_migrator, m1s_lookup_owner, m1s_tester, m1s_auditor)',
        (SELECT pg_catalog.string_agg(r.rolname::text, ', ' ORDER BY r.rolname)
         FROM pg_catalog.pg_roles r JOIN scratch_roles s ON s.rolname = r.rolname)),
    ('P12', CASE WHEN NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = 'ai_call_m1_scratch')
                 THEN 'PASS' ELSE 'BLOCKED' END,
        'scratch database ai_call_m1_scratch does not exist yet (it is never reused or dropped by M1R scripts)', NULL),
    ('P13', 'INFO', 'createrole_self_grant (M1R_provision_scratch_roles.sql forces it to empty in its own transaction)',
        COALESCE(NULLIF(pg_catalog.current_setting('createrole_self_grant'), ''), '(empty)')),
    ('P14', 'INFO', 'ADMIN OPTION on the group roles (needed only for future application/platform LOGIN provisioning, NOT for M1)',
        (SELECT pg_catalog.string_agg(
                    g.rolname || '=' || CASE WHEN NOT g.present THEN 'missing'
                                             WHEN pg_catalog.pg_has_role(session_user, g.oid, 'MEMBER WITH ADMIN OPTION')
                                             THEN 'yes' ELSE 'NO (application/platform LOGIN provisioning stays BLOCKED)' END,
                    '; ' ORDER BY g.rolname)
         FROM grp_state g)),
    ('P15', 'INFO', 'existing LOGIN roles that are members of the group roles (owner must confirm each)',
        (SELECT COALESCE(pg_catalog.string_agg(DISTINCT m.rolname || ' in ' || g.rolname, ', '), 'none')
         FROM pg_catalog.pg_auth_members am
         JOIN pg_catalog.pg_roles g ON g.oid = am.roleid
         JOIN pg_catalog.pg_roles m ON m.oid = am.member
         WHERE g.rolname IN ('ai_call_app', 'ai_call_platform') AND m.rolcanlogin))
)
SELECT count(*)                                                   AS m1p_total,
       count(*) FILTER (WHERE status = 'BLOCKED')                 AS m1p_blocked_count,
       count(*) FILTER (WHERE status = 'REVIEW')                  AS m1p_review_count,
       CASE WHEN count(*) FILTER (WHERE status = 'BLOCKED') > 0
              OR count(*) <> :m1p_expected_checks
              OR count(*) FILTER (WHERE status IS NULL OR status NOT IN ('PASS', 'BLOCKED', 'REVIEW', 'INFO')) > 0
            THEN 'true' ELSE 'false' END                          AS m1p_blocked,
       pg_catalog.string_agg(pg_catalog.format('%-8s %s  %s%s', COALESCE(status, 'NULL'), id, descr,
                                               CASE WHEN detail IS NULL THEN '' ELSE ': ' || detail END),
                             E'\n' ORDER BY id)                   AS m1p_report
FROM checks
\gset

ROLLBACK;

\echo ''
\echo '=== M1R PREFLIGHT (read-only; runner:' :m1p_runner ') ==='
\echo :m1p_report
\echo ''
\echo 'Checks:' :m1p_total '(expected' :m1p_expected_checks ')  BLOCKED:' :m1p_blocked_count '  REVIEW:' :m1p_review_count

\if :m1p_blocked
\echo 'M1R PREFLIGHT RESULT: BLOCKED - the revised M1 validation cannot start.'
\echo 'Do NOT use postgres or any other superuser as a workaround. Report this output to the owner.'
SELECT 1 / 0 AS m1p_stop;
\else
\echo 'M1R PREFLIGHT RESULT: READY - prerequisites present. Review every REVIEW/INFO line before provisioning.'
\endif
