-- ============================================================================
-- D8_platform_login.sql - provision the dedicated platform runtime LOGIN (design D8)
--
-- WHO RUNS IT: an administrator who may grant BYPASSRLS (PostgreSQL allows only a superuser to create a BYPASSRLS role),
-- connected to the TARGET database, in an environment where creating this identity has been explicitly approved.
-- It is NOT part of any migration (a migration owner must never be able to create a BYPASSRLS login), contains NO password,
-- and must NEVER be run against production or the shared scratch database without separate written approval.
--
--   psql -X -v ON_ERROR_STOP=1 -h <host> -p <port> -U <administrator> -d <target_database> \
--        -v platform_login=<new_role_name> -v target_database=<target_database> -v valid_until='<YYYY-MM-DD HH:MM+00>' -f D8_platform_login.sql
-- Then set the password interactively, ONE command, never in a file:   \password <new_role_name>
-- Afterwards run D8_platform_login_verify.sql.
--
-- What the role is (all required by app_is_platform_identity(), migration 018):
--   LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, BYPASSRLS (set directly), CONNECTION LIMIT 5, VALID UNTIL <valid_until> (required, must be in the future and at most 400 days away: the credential must be rotated),
--   member of ai_call_platform WITH INHERIT TRUE and SET FALSE, NOT a member of ai_call_app, owns nothing.
-- Table privileges come ONLY from ai_call_platform (design D9, migration 019), never from this role directly.
-- ============================================================================
\set ON_ERROR_STOP on
\if :{?platform_login}
\else
\echo 'D8: BLOCKED - pass -v platform_login=<role name>'
\quit
\endif
\if :{?valid_until}
\else
\echo 'D8: BLOCKED - pass -v valid_until=<timestamp>: the platform credential must have an expiry'
\quit
\endif
\if :{?target_database}
\else
\echo 'D8: BLOCKED - pass -v target_database=<database name>'
\quit
\endif

-- psql does not substitute variables inside a dollar-quoted body, so the values are passed through session settings
SELECT set_config('d8.platform_login', :'platform_login', false) AS login_setting, set_config('d8.target_database', :'target_database', false) AS database_setting, set_config('d8.valid_until', :'valid_until', false) AS expiry_setting \gset

DO $guard$
BEGIN
    IF current_database() <> current_setting('d8.target_database') THEN
        RAISE EXCEPTION 'D8: BLOCKED - connected to %, expected %', current_database(), current_setting('d8.target_database');
    END IF;
    IF current_setting('d8.platform_login') IN ('postgres', 'm1_provisioner', 'ai_call_app', 'ai_call_platform', 'm1s_app', 'm1s_migrator', 'm1s_lookup_owner')
       OR current_setting('d8.platform_login') !~ '^[a-z][a-z0-9_]{2,62}$' THEN
        RAISE EXCEPTION 'D8: BLOCKED - not an acceptable name for the dedicated platform login';
    END IF;
    IF current_setting('d8.valid_until')::timestamptz <= now() OR current_setting('d8.valid_until')::timestamptz > now() + interval '400 days' THEN
        RAISE EXCEPTION 'D8: BLOCKED - valid_until must be in the future and at most 400 days away';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_setting('d8.platform_login')) THEN
        RAISE EXCEPTION 'D8: BLOCKED - role % already exists; review it manually (this script never alters an existing role)', current_setting('d8.platform_login');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ai_call_platform' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls) THEN
        RAISE EXCEPTION 'D8: BLOCKED - ai_call_platform is missing or has unsafe attributes (apply migration 012 first)';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'D8: BLOCKED - only a superuser can create a BYPASSRLS role';
    END IF;
END
$guard$;

CREATE ROLE :"platform_login" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS INHERIT CONNECTION LIMIT 5 VALID UNTIL :'valid_until';
GRANT ai_call_platform TO :"platform_login" WITH INHERIT TRUE, SET FALSE;
REVOKE ALL ON DATABASE :"target_database" FROM :"platform_login";
GRANT CONNECT ON DATABASE :"target_database" TO :"platform_login";

\echo 'D8: role created WITHOUT a password. Set it now with:  \\password' :platform_login
