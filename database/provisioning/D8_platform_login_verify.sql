-- D8_platform_login_verify.sql - READ-ONLY. Verifies the dedicated platform login against design D8.
--   psql -X -w --csv -v ON_ERROR_STOP=1 -v platform_login=<role> -f D8_platform_login_verify.sql
-- Every row is PASS or FAIL; the last row (Z99) is PASS only if all are PASS.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
WITH r AS (SELECT * FROM pg_catalog.pg_roles WHERE rolname = :'platform_login'),
checks(id, descr, ok) AS (VALUES
  ('P01', 'role exists',                                              EXISTS (SELECT 1 FROM r)),
  ('P02', 'can log in',                                               COALESCE((SELECT rolcanlogin FROM r), false)),
  ('P03', 'not a superuser',                                          COALESCE((SELECT NOT rolsuper FROM r), false)),
  ('P04', 'BYPASSRLS set directly',                                   COALESCE((SELECT rolbypassrls FROM r), false)),
  ('P05', 'no CREATEROLE, CREATEDB or REPLICATION',                   COALESCE((SELECT NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication FROM r), false)),
  ('P06', 'connection limit is set (> 0)',                            COALESCE((SELECT rolconnlimit > 0 FROM r), false)),
  ('P07', 'inherits ai_call_platform privileges',                     COALESCE((SELECT pg_catalog.pg_has_role(oid, 'ai_call_platform', 'USAGE') FROM r), false)),
  ('P08', 'membership grant has INHERIT true and SET false',          EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m JOIN r ON r.oid = m.member
                                                                             JOIN pg_catalog.pg_roles g ON g.oid = m.roleid AND g.rolname = 'ai_call_platform'
                                                                            WHERE m.inherit_option AND NOT m.set_option)),
  ('P09', 'not a member of ai_call_app in any way',                   COALESCE((SELECT NOT pg_catalog.pg_has_role(oid, 'ai_call_app', 'MEMBER') FROM r), false)),
  ('P10', 'member of no role other than ai_call_platform',            COALESCE((SELECT count(*) = 0 FROM pg_catalog.pg_auth_members m JOIN r ON r.oid = m.member
                                                                                 JOIN pg_catalog.pg_roles g ON g.oid = m.roleid WHERE g.rolname <> 'ai_call_platform'), false)),
  ('P11', 'owns no relation, function or schema in this database',    COALESCE((SELECT
        NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relowner = r.oid)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.proowner = r.oid)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspowner = r.oid) FROM r), false)),
  ('P13', 'credential expiry is set and still in the future',        COALESCE((SELECT rolvaliduntil IS NOT NULL AND rolvaliduntil > now() FROM r), false)),
  ('P12', 'the platform and tenant identity helpers exist (018)',     to_regprocedure('public.app_is_platform_identity()') IS NOT NULL AND to_regprocedure('public.app_is_tenant_identity()') IS NOT NULL)),
final AS (SELECT id, descr, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS status FROM checks)
SELECT id, descr, status FROM final
UNION ALL SELECT 'Z99', 'all checks pass', CASE WHEN count(*) FILTER (WHERE status = 'FAIL') = 0 THEN 'PASS' ELSE 'FAIL' END FROM final
ORDER BY 1;
ROLLBACK;
