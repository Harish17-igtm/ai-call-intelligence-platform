-- =============================================================================
-- M1R_provision_scratch_roles.sql  -  revised M1 scratch provisioning  (rev. 2)
-- [rev. 2] execution-safety rules and the partial-execution recovery note were
-- added as comments and one \echo message was reworded; the executable SQL is
-- unchanged.
--
-- STATUS: proposed, NOT executed. Run only manually, after explicit owner
-- approval, and only after M1R_preflight.sql reported READY.
--
-- Run as the existing NON-superuser provisioning account (LOGIN, CREATEROLE,
-- CREATEDB, BYPASSRLS), connected ONLY to the postgres maintenance database:
--   psql -X -v ON_ERROR_STOP=1 -h localhost -p 5432 -U <provisioning_account> -d postgres -f database/M1R_provision_scratch_roles.sql
-- Do NOT add -1 / --single-transaction (CREATE DATABASE cannot run inside a
-- transaction block; the script manages its own transactions).
--
-- What it does:
--   1. Re-checks the preflight requirements (stops on any failure).
--   2. Transaction 1: creates four scratch roles WITHOUT passwords:
--        m1s_migrator      LOGIN   - owner of ai_call_m1_scratch; applies 001-014
--        m1s_lookup_owner  NOLOGIN - NOINHERIT BYPASSRLS; future owner of the lookup
--        m1s_tester        LOGIN   - runtime tests (never gets m1s_lookup_owner)
--        m1s_auditor       LOGIN   - read-only catalog / cluster checks
--      LOGIN roles get CONNECTION LIMIT 2 and VALID UNTIL now() + 7 days.
--      createrole_self_grant is forced to '' so the provisioning account
--      receives only PostgreSQL's automatic ADMIN-only grant (no SET, no INHERIT).
--   3. Grants itself SET on m1s_migrator (needed: CREATE DATABASE ... OWNER
--      requires being able to SET ROLE to the owner), creates the database.
--   4. Transaction 2: as m1s_migrator (the database owner) removes PUBLIC's
--      default CONNECT/TEMPORARY on the scratch database, grants CONNECT only to
--      the scratch roles and the provisioning account, then removes its own SET
--      on m1s_migrator; postconditions abort the transaction on failure.
--
-- [rev. 2] EXECUTION SAFETY (PowerShell; the owner runs every command):
--   * Run each command on its own: paste ONE line, press Enter, answer the
--     password prompt, check the exit code, then paste the next line.
--   * Never paste several independent commands at once when any of them can
--     ask for a password: the prompt would read the next pasted line as the
--     password. (The migration foreach loop is ONE PowerShell statement and
--     may be pasted as a single command.)
--   * Afterwards set each LOGIN password with its own command, one at a time,
--     interactively (never in files): \password m1s_migrator, then
--     \password m1s_tester, then \password m1s_auditor.
--     m1s_lookup_owner never gets a password and can never log in.
--
-- [rev. 2] PARTIAL-EXECUTION RECOVERY - inspect first; NOTHING is automatic.
--   psql stops at the first error. Transactions 1 and 2 are atomic; the
--   self-grant and CREATE DATABASE (step 3) are separate autocommitted
--   statements. If transaction 1 itself failed, it was rolled back and no
--   scratch role exists (confirm with query [1]). Otherwise one of these
--   partial states remains:
--   A. Transaction 1 committed, a later step failed before CREATE DATABASE
--      (for example the self-grant failed or the session was lost):
--        - the 4 m1s_* roles: LOGIN roles without a password yet, and
--          m1s_lookup_owner (NOLOGIN, BYPASSRLS, owning nothing);
--        - the provisioning account's automatic ADMIN-only grant on each role;
--        - the temporary SET grant on m1s_migrator ONLY if the self-grant ran;
--        - no database.
--   B. CREATE DATABASE succeeded, transaction 2 failed (rolled back):
--        - everything in A, including the temporary SET grant on m1s_migrator;
--        - ai_call_m1_scratch, owned by m1s_migrator, copied from template0
--          (no project objects), still with PostgreSQL's default database
--          privileges: the owner m1s_migrator has all of them and PUBLIC has
--          CONNECT and TEMPORARY, so ANY login role of the server can connect
--          to this empty database until the privileges are restricted; the
--          explicit CONNECT grants of transaction 2 do not exist.
--   C. CREATE DATABASE itself failed:
--        - everything in A, including the temporary SET grant on m1s_migrator;
--        - no database (confirm with query [3]).
--   Inspect BEFORE any recovery - read-only queries, run as the provisioning
--   account connected to postgres only (never to any other database):
--   [1] SELECT rolname, rolcanlogin, rolinherit, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, rolvaliduntil FROM pg_catalog.pg_roles WHERE rolname LIKE 'm1s\_%' ORDER BY 1;
--   [2] SELECT r.rolname AS granted_role, m.rolname AS member, g.rolname AS grantor, am.admin_option, am.inherit_option, am.set_option FROM pg_catalog.pg_auth_members am JOIN pg_catalog.pg_roles r ON r.oid = am.roleid JOIN pg_catalog.pg_roles m ON m.oid = am.member LEFT JOIN pg_catalog.pg_roles g ON g.oid = am.grantor WHERE r.rolname LIKE 'm1s\_%' OR m.rolname LIKE 'm1s\_%' ORDER BY 1, 2, 3;
--   [3] SELECT d.datname, pg_catalog.pg_get_userbyid(d.datdba) AS owner, CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee)::text END AS grantee, a.privilege_type FROM pg_catalog.pg_database d LEFT JOIN LATERAL pg_catalog.aclexplode(COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))) a ON TRUE WHERE d.datname = 'ai_call_m1_scratch' ORDER BY 3, 4;
--   [4] SELECT r.rolname, d.deptype, d.classid::pg_catalog.regclass AS catalog, d.objid, COALESCE((SELECT x.datname FROM pg_catalog.pg_database x WHERE x.oid = d.dbid), '(cluster-wide object)') AS in_database FROM pg_catalog.pg_shdepend d JOIN pg_catalog.pg_roles r ON r.oid = d.refobjid WHERE d.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass AND r.rolname LIKE 'm1s\_%' ORDER BY 1, 2;
--   [1] which scratch roles exist and their attributes; [2] memberships - the
--   temporary SET grant is granted_role = m1s_migrator, member = the
--   provisioning account, set_option = true; [3] the scratch database, its
--   owner and effective privileges (no rows = no database); [4] objects and
--   privileges that still reference the scratch roles (deptype o = owner,
--   a = privilege).
--   Completing or cleaning up a partial state is a SEPARATE operation that
--   needs its own reviewed plan and explicit approval, based on this
--   inspection and on the cause of the failure. This script never drops,
--   revokes or retries anything, and re-running it is refused while any
--   scratch role exists. Verified prerequisites for such a plan (PostgreSQL
--   18.6): removing a membership grant needs ADMIN OPTION on that role
--   (user.c); DROP ROLE needs CREATEROLE plus ADMIN OPTION (user.c) and fails
--   while the role is still referenced in any database (DROP ROLE docs);
--   DROP DATABASE needs the privileges of the database owner (dbcommands.c)
--   and cannot drop the database the session is connected to.
--   Never use postgres or any other superuser as a workaround.
--
-- No password, secret or protected database name is used. Exit code 3 on any
-- failure. Roles are cluster-wide: cleanup (DROP / NOLOGIN) is a separately
-- approved operation and is NOT part of this script.
-- =============================================================================

\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\pset footer off

-- -----------------------------------------------------------------------------
-- 1. Guards
-- -----------------------------------------------------------------------------
DO $guard$
DECLARE
    v_me pg_catalog.pg_roles%ROWTYPE;
BEGIN
    IF pg_catalog.current_database() <> 'postgres' THEN
        RAISE EXCEPTION 'M1R PROVISION: BLOCKED - connect to the postgres maintenance database only (connected to %)',
            pg_catalog.current_database();
    END IF;
    IF session_user <> current_user THEN
        RAISE EXCEPTION 'M1R PROVISION: BLOCKED - do not run under SET ROLE';
    END IF;
    SELECT * INTO v_me FROM pg_catalog.pg_roles WHERE rolname = session_user;
    IF NOT FOUND OR v_me.rolsuper THEN
        RAISE EXCEPTION 'M1R PROVISION: BLOCKED - superuser sessions are prohibited; do not use postgres or any superuser as a workaround';
    END IF;
    IF NOT (v_me.rolcanlogin AND v_me.rolcreaterole AND v_me.rolcreatedb AND v_me.rolbypassrls) THEN
        RAISE EXCEPTION 'M1R PROVISION: BLOCKED - the provisioning account needs LOGIN, CREATEROLE, CREATEDB and BYPASSRLS';
    END IF;
    IF pg_catalog.current_setting('server_version_num')::int NOT BETWEEN 180000 AND 189999 THEN
        RAISE EXCEPTION 'M1R PROVISION: BLOCKED - PostgreSQL 18 required';
    END IF;
    IF (SELECT count(*) FROM pg_catalog.pg_roles
        WHERE rolname IN ('ai_call_app', 'ai_call_platform')
          AND NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)) <> 2 THEN
        RAISE EXCEPTION 'M1R PROVISION: BLOCKED - ai_call_app / ai_call_platform missing or with unsafe attributes';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles
               WHERE rolname IN ('m1s_migrator', 'm1s_lookup_owner', 'm1s_tester', 'm1s_auditor')) THEN
        RAISE EXCEPTION 'M1R PROVISION: BLOCKED - a scratch role already exists; its state cannot be assumed';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = 'ai_call_m1_scratch') THEN
        RAISE EXCEPTION 'M1R PROVISION: BLOCKED - ai_call_m1_scratch already exists; it is never reused or dropped here';
    END IF;
END
$guard$;

-- -----------------------------------------------------------------------------
-- 2. Transaction 1: scratch roles (no passwords)
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL createrole_self_grant = '';

DO $roles$
DECLARE
    v_until text := (pg_catalog.now() + interval '7 days')::text;
BEGIN
    EXECUTE pg_catalog.format(
        'CREATE ROLE m1s_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2 VALID UNTIL %L',
        v_until);
    EXECUTE pg_catalog.format(
        'CREATE ROLE m1s_tester LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2 VALID UNTIL %L',
        v_until);
    EXECUTE pg_catalog.format(
        'CREATE ROLE m1s_auditor LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2 VALID UNTIL %L',
        v_until);
    EXECUTE 'CREATE ROLE m1s_lookup_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS';
END
$roles$;

DO $post_roles$
DECLARE
    v_fail text[] := ARRAY[]::text[];
BEGIN
    IF (SELECT count(*) FROM pg_catalog.pg_roles
        WHERE rolname IN ('m1s_migrator', 'm1s_tester', 'm1s_auditor')
          AND rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication OR rolinherit)) <> 3 THEN
        v_fail := pg_catalog.array_append(v_fail, 'LOGIN scratch roles do not have the expected attributes');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles
                   WHERE rolname = 'm1s_lookup_owner' AND NOT rolcanlogin AND NOT rolinherit AND rolbypassrls
                     AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication)) THEN
        v_fail := pg_catalog.array_append(v_fail, 'm1s_lookup_owner does not have NOLOGIN NOINHERIT BYPASSRLS only');
    END IF;
    -- Every membership in or of a scratch role must be the automatic ADMIN-only grant
    -- to the provisioning account (no SET, no INHERIT); no scratch role belongs to anything.
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
               WHERE r.rolname LIKE 'm1s\_%'
                 AND (am.set_option OR am.inherit_option
                      OR am.member <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = session_user))) THEN
        v_fail := pg_catalog.array_append(v_fail, 'a scratch role has a member with SET/INHERIT or an unexpected member');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am JOIN pg_catalog.pg_roles r ON r.oid = am.member
               WHERE r.rolname LIKE 'm1s\_%') THEN
        v_fail := pg_catalog.array_append(v_fail, 'a scratch role is a member of another role');
    END IF;
    IF pg_catalog.cardinality(v_fail) > 0 THEN
        RAISE EXCEPTION 'M1R PROVISION: role postconditions failed: %', pg_catalog.array_to_string(v_fail, '; ');
    END IF;
END
$post_roles$;

COMMIT;
\echo 'M1R PROVISION: 4 scratch roles created (no passwords yet).'

-- -----------------------------------------------------------------------------
-- 3. Scratch database (CREATE DATABASE cannot run inside a transaction block)
--    [rev. 2] If this step or transaction 2 fails, STOP and follow
--    PARTIAL-EXECUTION RECOVERY in the header (inspect first; no retry).
-- -----------------------------------------------------------------------------
GRANT m1s_migrator TO SESSION_USER WITH INHERIT FALSE, SET TRUE;
CREATE DATABASE ai_call_m1_scratch WITH OWNER = m1s_migrator TEMPLATE = template0 ENCODING = 'UTF8';

-- -----------------------------------------------------------------------------
-- 4. Transaction 2: restrict CONNECT (DD-06), drop the temporary SET grant
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL ROLE m1s_migrator;
REVOKE ALL ON DATABASE ai_call_m1_scratch FROM PUBLIC;
GRANT CONNECT ON DATABASE ai_call_m1_scratch TO m1s_tester, m1s_auditor, SESSION_USER;
RESET ROLE;
REVOKE m1s_migrator FROM SESSION_USER;

DO $post_db$
DECLARE
    v_fail text[] := ARRAY[]::text[];
    v_me   oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = session_user);
BEGIN
    IF (SELECT pg_catalog.pg_get_userbyid(datdba) FROM pg_catalog.pg_database WHERE datname = 'ai_call_m1_scratch')
       IS DISTINCT FROM 'm1s_migrator' THEN
        v_fail := pg_catalog.array_append(v_fail, 'ai_call_m1_scratch is not owned by m1s_migrator');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_database d, LATERAL pg_catalog.aclexplode(d.datacl) a
               WHERE d.datname = 'ai_call_m1_scratch' AND a.grantee = 0) THEN
        v_fail := pg_catalog.array_append(v_fail, 'PUBLIC still has a privilege on ai_call_m1_scratch');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members am
               WHERE am.roleid = pg_catalog.to_regrole('m1s_migrator') AND am.member = v_me
                 AND (am.set_option OR am.inherit_option)) THEN
        v_fail := pg_catalog.array_append(v_fail, 'provisioning account still has SET/INHERIT on m1s_migrator');
    END IF;
    IF pg_catalog.cardinality(v_fail) > 0 THEN
        RAISE EXCEPTION 'M1R PROVISION: database postconditions failed: %', pg_catalog.array_to_string(v_fail, '; ');
    END IF;
END
$post_db$;

COMMIT;

\echo 'M1R PROVISION RESULT: DONE - ai_call_m1_scratch created (owner m1s_migrator, CONNECT only for scratch roles).'
\echo 'Next: set each LOGIN password with its own \\password command, ONE command at a time (m1s_migrator, m1s_tester, m1s_auditor), then apply migrations as m1s_migrator.'
