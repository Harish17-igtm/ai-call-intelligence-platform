-- preflight_privileges.sql - READ-ONLY pre-dump check, run by the authorized operator AS THE ACCOUNT THAT WILL TAKE THE DUMP.
--   psql -X -W -h <HOST> -p <PORT> -U <ACCOUNT> -d ai_call_m1_scratch --csv -v ON_ERROR_STOP=1 \
--        -v expected_user=<ACCOUNT> -v expected_database=ai_call_m1_scratch -f preflight_privileges.sql > preflight_output.csv
-- (-W makes psql ask for the password; it is never part of the command, a file or the output.)
-- Reads catalogs only, never a table row. Every row is PASS, FAIL or INFO; Z99 is PASS only if no row is FAIL.
-- A schema-only pg_dump takes an ACCESS SHARE lock on every table and reads sequence state, which needs SELECT on them: P09 and P10 test exactly that.
\set ON_ERROR_STOP on
\if :{?expected_user}
\else
\echo 'preflight: pass -v expected_user=<account>'
\quit
\endif
\if :{?expected_database}
\else
\echo 'preflight: pass -v expected_database=<database>'
\quit
\endif
BEGIN READ ONLY;
WITH me AS (SELECT * FROM pg_catalog.pg_roles WHERE rolname = current_user),
rel AS (SELECT c.oid, c.relname, c.relkind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'),
checks(id, descr, status, detail) AS (VALUES
  ('P01', 'connected to the expected database',            CASE WHEN current_database() = :'expected_database' THEN 'PASS' ELSE 'FAIL' END, current_database()),
  ('P02', 'connected as the expected account, no SET ROLE', CASE WHEN current_user = :'expected_user' AND session_user = :'expected_user' THEN 'PASS' ELSE 'FAIL' END, current_user || '/' || session_user),
  ('P03', 'server is PostgreSQL 18',                        CASE WHEN current_setting('server_version_num')::int BETWEEN 180000 AND 189999 THEN 'PASS' ELSE 'FAIL' END, current_setting('server_version')),
  ('P04', 'not a superuser and no BYPASSRLS',               CASE WHEN (SELECT NOT rolsuper AND NOT rolbypassrls FROM me) THEN 'PASS' ELSE 'FAIL' END, (SELECT 'super=' || rolsuper || ' bypassrls=' || rolbypassrls FROM me)),
  ('P05', 'no CREATEDB, CREATEROLE or REPLICATION',         CASE WHEN (SELECT NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication FROM me) THEN 'PASS' ELSE 'FAIL' END, (SELECT 'createdb=' || rolcreatedb || ' createrole=' || rolcreaterole || ' replication=' || rolreplication FROM me)),
  ('P06', 'member of no other role',                        CASE WHEN (SELECT count(*) FROM pg_catalog.pg_auth_members m JOIN me ON me.oid = m.member) = 0 THEN 'PASS' ELSE 'FAIL' END,
        (SELECT count(*)::text || ' membership(s)' FROM pg_catalog.pg_auth_members m JOIN me ON me.oid = m.member)),
  ('P07', 'credential expiry (informational)',              'INFO', (SELECT coalesce(rolvaliduntil::text, 'no expiry') || ', connection limit ' || rolconnlimit FROM me)),
  ('P08', 'the account owns nothing in this database',      CASE WHEN (SELECT count(*) FROM rel, me WHERE pg_catalog.pg_get_userbyid((SELECT relowner FROM pg_catalog.pg_class WHERE oid = rel.oid)) = me.rolname) = 0
                                                                 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p, me WHERE p.proowner = me.oid) THEN 'PASS' ELSE 'FAIL' END, ''),
  ('P09', 'SELECT on every table of schema public',         CASE WHEN (SELECT count(*) FROM rel WHERE relkind IN ('r','p') AND NOT pg_catalog.has_table_privilege(current_user, oid, 'SELECT')) = 0 THEN 'PASS' ELSE 'FAIL' END,
        (SELECT count(*) FILTER (WHERE relkind IN ('r','p'))::text || ' tables, missing SELECT on: ' || coalesce(string_agg(relname, ' ' ORDER BY relname) FILTER (WHERE relkind IN ('r','p') AND NOT pg_catalog.has_table_privilege(current_user, oid, 'SELECT')), 'none') FROM rel)),
  ('P10', 'SELECT on every sequence of schema public',      CASE WHEN (SELECT count(*) FROM rel WHERE relkind = 'S' AND NOT (CASE WHEN relkind = 'S' THEN pg_catalog.has_sequence_privilege(current_user, oid, 'SELECT') END)) = 0 THEN 'PASS' ELSE 'FAIL' END,
        (SELECT count(*) FILTER (WHERE relkind = 'S')::text || ' sequences' FROM rel)),
  ('P11', 'no write privilege on any table (read-only account)', CASE WHEN (SELECT count(*) FROM rel WHERE relkind IN ('r','p') AND (pg_catalog.has_table_privilege(current_user, oid, 'INSERT') OR pg_catalog.has_table_privilege(current_user, oid, 'UPDATE')
                                                                 OR pg_catalog.has_table_privilege(current_user, oid, 'DELETE') OR pg_catalog.has_table_privilege(current_user, oid, 'TRUNCATE'))) = 0 THEN 'PASS' ELSE 'FAIL' END, ''),
  ('P12', 'cannot create objects (schema public, database)', CASE WHEN NOT pg_catalog.has_schema_privilege(current_user, 'public', 'CREATE') AND NOT pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE') THEN 'PASS' ELSE 'FAIL' END, ''),
  ('P13', 'row security applies to this account (informational: a schema-only dump reads no rows)', 'INFO', (SELECT coalesce(string_agg(t || '=' || pg_catalog.row_security_active(('public.' || t)::regclass)::text, ' ' ORDER BY t), 'tables missing') FROM unnest(ARRAY['employees','call_recordings','organizations','users','departments']) t WHERE to_regclass('public.' || t) IS NOT NULL)),
  ('P14', 'object counts in public (informational)',         'INFO', (SELECT 'tables=' || count(*) FILTER (WHERE relkind IN ('r','p')) || ' sequences=' || count(*) FILTER (WHERE relkind = 'S') || ' views=' || count(*) FILTER (WHERE relkind IN ('v','m')) FROM rel))
)
SELECT id, descr, status, detail FROM checks
UNION ALL SELECT 'Z99', 'all required checks pass', CASE WHEN count(*) FILTER (WHERE status = 'FAIL') = 0 THEN 'PASS' ELSE 'FAIL' END, count(*) FILTER (WHERE status = 'FAIL')::text || ' failing' FROM checks
ORDER BY 1;
ROLLBACK;
