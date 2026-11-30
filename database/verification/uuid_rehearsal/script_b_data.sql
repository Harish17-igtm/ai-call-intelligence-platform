-- =============================================================================
-- script_b_data.sql - READ-ONLY data verification of the employee UUID/BIGINT cutover (post-017 shape).
--
--   psql -X -w --csv -v ON_ERROR_STOP=1 -v stage=data-only|final -v clone_source=<text> -v dump_sha256=<64 hex>
--        -v src_organizations=N -v src_users=N -v src_departments=N -v src_employees=N -v src_recordings=N
--        -f script_b_data.sql
-- Output: counts and check identifiers only. No tenant row or personal datum is selected.
-- Statuses: PASS | FAIL | BLOCKED | INFO | N/A. Z99 is PASS only when nothing is FAIL or BLOCKED.
--
-- Visibility gate D01: the verification identity must hold a DIRECT rolsuper OR rolbypassrls attribute
-- (membership in a bypass role does not count), current_user must equal session_user, row_security_active()
-- must be false on all five data tables, and the RLS/FORCE state must match the stage. While D01 is not
-- satisfied every data check is BLOCKED and coverage is reported as unavailable.
-- Population gates: employee- and recording-based checks are BLOCKED on an empty table (never a vacuous PASS).
-- =============================================================================
\set ON_ERROR_STOP on
\pset pager off
\if :{?stage}
\else
\set stage UNSET
\endif
\if :{?clone_source}
\else
\set clone_source UNSET
\endif
\if :{?dump_sha256}
\else
\set dump_sha256 UNSET
\endif
\if :{?src_organizations}
\else
\set src_organizations UNSET
\endif
\if :{?src_users}
\else
\set src_users UNSET
\endif
\if :{?src_departments}
\else
\set src_departments UNSET
\endif
\if :{?src_employees}
\else
\set src_employees UNSET
\endif
\if :{?src_recordings}
\else
\set src_recordings UNSET
\endif

BEGIN READ ONLY;
SET LOCAL statement_timeout = '300s';
SET LOCAL search_path = pg_catalog;

SELECT 'RUN' AS record, current_database() AS database, current_user AS run_as, session_user AS session_as,
       version() AS server, pg_is_in_recovery() AS in_recovery, :'stage' AS stage,
       :'clone_source' AS declared_source, :'dump_sha256' AS declared_dump_sha256;

-- Stage 0: required tables, columns and the identity sequence exist (never crashes)
WITH tabs(rel) AS (VALUES ('employees'),('call_recordings'),('organizations'),('users'),('departments')),
req(rel, col) AS (VALUES ('employees','employee_id'),('employees','legacy_employee_id'),('employees','manager_employee_id'),
  ('employees','legacy_manager_employee_id'),('employees','organization_id'),('call_recordings','employee_id'),
  ('call_recordings','legacy_employee_id'),('call_recordings','organization_id'),('organizations','organization_id')),
mt AS (SELECT string_agg(rel, ',') AS l FROM tabs WHERE to_regclass('public.' || rel) IS NULL),
mc AS (SELECT string_agg(r.rel || '.' || r.col, ',') AS l FROM req r
        WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.' || r.rel)
                           AND a.attname::text = r.col AND NOT a.attisdropped)),
sq AS (SELECT max(n.nspname::text) AS sch, max(s.relname::text) AS nm, count(*) AS cnt
         FROM pg_depend d
         JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
         JOIN pg_namespace n ON n.oid = s.relnamespace
         JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid AND a.attname = 'legacy_employee_id'
        WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.objsubid = 0
          AND d.refobjsubid > 0 AND d.deptype = 'i' AND d.refobjid = to_regclass('public.employees'))
SELECT (mt.l IS NULL AND mc.l IS NULL AND sq.cnt = 1) AS schema_ok,
       concat_ws('; ', 'tables: ' || mt.l, 'columns: ' || mc.l,
                 CASE WHEN sq.cnt <> 1 THEN 'identity sequence of legacy_employee_id not found uniquely' END) AS missing_list,
       coalesce(sq.sch, '') AS seq_schema, coalesce(sq.nm, '') AS seq_name
  FROM mt, mc, sq \gset

\if :schema_ok
WITH
stg AS (SELECT CASE WHEN :'stage' = 'data-only' THEN 'data-only' ELSE 'final' END AS eff),
idn AS (SELECT coalesce((SELECT r.rolsuper OR r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user), false) AS direct_ok,
               (current_user = session_user) AS same),
rsa AS (SELECT NOT row_security_active(to_regclass('public.employees'))
           AND NOT row_security_active(to_regclass('public.call_recordings'))
           AND NOT row_security_active(to_regclass('public.organizations'))
           AND NOT row_security_active(to_regclass('public.users'))
           AND NOT row_security_active(to_regclass('public.departments')) AS inactive),
fl AS (SELECT count(*) FILTER (WHERE c.relrowsecurity) AS en, count(*) FILTER (WHERE c.relforcerowsecurity) AS fo
         FROM (VALUES ('employees'),('call_recordings'),('organizations'),('users'),('departments')) t(tbl)
         JOIN pg_class c ON c.relnamespace = 'public'::regnamespace AND c.relname::text = t.tbl),
-- data-only stage: pg_dump places ENABLE ROW SECURITY in post-data but the FORCE flag in pre-data (observed on PG 18.7), so the
-- restored state is either everything on (enabled 5/5, forced 5/5) or RLS not yet enabled (enabled 0/5, forced 0 or 5 of 5).
-- FORCE without ENABLE filters nothing. Any partly enabled state (1..4 enabled, or enabled with FORCE missing) is rejected.
st AS (SELECT CASE WHEN (SELECT eff FROM stg) = 'final' THEN (en = 5 AND fo = 5)
                   ELSE ((en = 5 AND fo = 5) OR (en = 0 AND fo IN (0, 5))) END AS ok, en, fo FROM fl),
vis AS (SELECT (SELECT direct_ok FROM idn) AND (SELECT same FROM idn) AND (SELECT inactive FROM rsa) AND (SELECT ok FROM st) AS ok),
cnt AS (SELECT (SELECT count(*) FROM public.organizations) AS org, (SELECT count(*) FROM public.users) AS usr,
               (SELECT count(*) FROM public.departments) AS dep, (SELECT count(*) FROM public.employees) AS emp,
               (SELECT count(*) FROM public.call_recordings) AS rec),
-- population gates: NULL = blocked (not visible, or table empty); only TRUE lets a check run
ge AS (SELECT CASE WHEN NOT (SELECT ok FROM vis) THEN NULL::boolean ELSE (SELECT emp FROM cnt) > 0 END AS ok),
gr AS (SELECT CASE WHEN NOT (SELECT ok FROM vis) THEN NULL::boolean ELSE (SELECT rec FROM cnt) > 0 END AS ok),
tenant(tbl) AS (VALUES ('organizations'),('users'),('departments'),('employees'),('call_categories'),
  ('product_services'),('call_recordings'),('recording_metadata'),('audit_logs'),('notifications'),
  ('organization_subscriptions'),('usage_logs')),
seqv AS (SELECT last_value, is_called FROM :"seq_schema".:"seq_name"),
seqp AS (SELECT s.seqtypid::regtype::text AS typ, s.seqstart, s.seqincrement, s.seqmin, s.seqmax, s.seqcycle
           FROM pg_sequence s WHERE s.seqrelid = to_regclass(format('%I.%I', :'seq_schema', :'seq_name'))),
nxt AS (SELECT CASE WHEN v.is_called THEN v.last_value::numeric + p.seqincrement ELSE v.last_value::numeric END AS n
          FROM seqv v, seqp p),
mx AS (SELECT max(legacy_employee_id) AS m FROM public.employees),
checks(id, area, descr, kind, na, failing, detail) AS (
  SELECT 'I01','identity','stage is exactly data-only or final','check',false,
         (CASE WHEN :'stage' IN ('data-only','final') THEN 0 ELSE 1 END)::bigint, 'stage=' || :'stage'
  UNION ALL SELECT 'I02','identity','clone_source is supplied and non-empty','check',false,
         (CASE WHEN :'clone_source' <> '' AND :'clone_source' <> 'UNSET' THEN 0 ELSE 1 END)::bigint, 'clone_source=' || :'clone_source'
  UNION ALL SELECT 'I03','identity','dump_sha256 is exactly 64 hexadecimal characters','check',false,
         (CASE WHEN :'dump_sha256' ~ '^[0-9a-fA-F]{64}$' THEN 0 ELSE 1 END)::bigint, 'format check only; the value itself is operator-supplied'
  UNION ALL SELECT 'D00','scope','required tables, columns and identity sequence exist','check',false,0::bigint,'all present'
  UNION ALL SELECT 'D01','guard','verification identity proven able to see every row','check',false,
         (CASE WHEN (SELECT ok FROM vis) THEN 0 ELSE 1 END)::bigint,
         'direct rolsuper-or-rolbypassrls=' || (SELECT direct_ok FROM idn) || '; current_user=session_user=' || (SELECT same FROM idn)
         || '; row_security_inactive_on_5_tables=' || (SELECT inactive FROM rsa)
         || '; rls_state_ok(' || (SELECT eff FROM stg) || ')=' || (SELECT ok FROM st)
         || ' [enabled=' || (SELECT en FROM st) || '/5, forced=' || (SELECT fo FROM st) || '/5]'
  UNION ALL SELECT 'D02','rls','RLS ENABLED on all 12 tenant tables in the clone','check',((SELECT eff FROM stg) = 'data-only'),
         count(*) FILTER (WHERE NOT coalesce(c.relrowsecurity,false)), string_agg(t.tbl, ',') FILTER (WHERE NOT coalesce(c.relrowsecurity,false))
    FROM tenant t LEFT JOIN pg_class c ON c.relnamespace = 'public'::regnamespace AND c.relname::text = t.tbl AND c.relkind IN ('r','p')
  UNION ALL SELECT 'D03','rls','FORCE RLS on all 12 tenant tables in the clone','check',((SELECT eff FROM stg) = 'data-only'),
         count(*) FILTER (WHERE NOT coalesce(c.relforcerowsecurity,false)), string_agg(t.tbl, ',') FILTER (WHERE NOT coalesce(c.relforcerowsecurity,false))
    FROM tenant t LEFT JOIN pg_class c ON c.relnamespace = 'public'::regnamespace AND c.relname::text = t.tbl AND c.relkind IN ('r','p')
  UNION ALL SELECT 'D04','rls','26 tenant policies present in the clone','check',((SELECT eff FROM stg) = 'data-only'),
         (SELECT (CASE WHEN count(*) = 26 THEN 0 ELSE 1 END)::bigint FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
           WHERE c.relnamespace = 'public'::regnamespace AND c.relname::text IN (SELECT tbl FROM tenant)), NULL
  UNION ALL SELECT 'D05','scope','employees table is not empty','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN 0 END,
         CASE WHEN (SELECT ok FROM vis) THEN 'employees=' || (SELECT emp FROM cnt) ELSE 'UNAVAILABLE: full visibility not verified (D01)' END
  UNION ALL SELECT 'D06','scope','call_recordings table is not empty','check',false,
         CASE WHEN (SELECT ok FROM gr) IS TRUE THEN 0 END,
         CASE WHEN (SELECT ok FROM vis) THEN 'recordings=' || (SELECT rec FROM cnt) ELSE 'UNAVAILABLE: full visibility not verified (D01)' END
  UNION ALL SELECT 'D07','scope','organizations table is not empty','check',false,
         CASE WHEN NOT (SELECT ok FROM vis) THEN NULL WHEN (SELECT org FROM cnt) = 0 THEN NULL ELSE 0 END,
         CASE WHEN (SELECT ok FROM vis) THEN 'organizations=' || (SELECT org FROM cnt) ELSE 'UNAVAILABLE: full visibility not verified (D01)' END
  UNION ALL SELECT 'D08','orgs','every employee organization_id exists in organizations','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees e
              WHERE NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.organization_id = e.organization_id)) END, NULL
  UNION ALL SELECT 'D09','orgs','every recording organization_id exists in organizations','check',false,
         CASE WHEN (SELECT ok FROM gr) IS TRUE THEN (SELECT count(*) FROM public.call_recordings r
              WHERE NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.organization_id = r.organization_id)) END, NULL
  UNION ALL SELECT 'D10','orgs','organization coverage (counts only; shown only when D01 is satisfied)','info',false,NULL::bigint,
         CASE WHEN (SELECT ok FROM vis) THEN
              'organizations=' || (SELECT org FROM cnt)
              || '; with_employees=' || (SELECT count(DISTINCT organization_id) FROM public.employees)
              || '; with_recordings=' || (SELECT count(DISTINCT organization_id) FROM public.call_recordings)
              || '; without_employees=' || (SELECT count(*) FROM public.organizations o WHERE NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.organization_id = o.organization_id))
              ELSE 'COVERAGE UNAVAILABLE: full row visibility is not verified (D01 not satisfied); any visible subset is not authoritative' END
  UNION ALL SELECT 'D11','parity','clone row counts equal the operator-supplied source counts for the 5 data tables','check',false,
         CASE WHEN (SELECT ok FROM vis)
                   AND :'src_organizations' ~ '^[0-9]+$' AND :'src_users' ~ '^[0-9]+$' AND :'src_departments' ~ '^[0-9]+$'
                   AND :'src_employees' ~ '^[0-9]+$' AND :'src_recordings' ~ '^[0-9]+$'
              THEN ((SELECT org FROM cnt) <> :'src_organizations'::bigint)::int + ((SELECT usr FROM cnt) <> :'src_users'::bigint)::int
                 + ((SELECT dep FROM cnt) <> :'src_departments'::bigint)::int + ((SELECT emp FROM cnt) <> :'src_employees'::bigint)::int
                 + ((SELECT rec FROM cnt) <> :'src_recordings'::bigint)::int END,
         CASE WHEN (SELECT ok FROM vis) THEN 'clone: org=' || (SELECT org FROM cnt) || ' usr=' || (SELECT usr FROM cnt) || ' dep=' || (SELECT dep FROM cnt)
              || ' emp=' || (SELECT emp FROM cnt) || ' rec=' || (SELECT rec FROM cnt) ELSE 'UNAVAILABLE: full visibility not verified (D01)' END
  UNION ALL SELECT 'D12','nulls','NULL employee_id, legacy_employee_id or organization_id in employees','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees WHERE employee_id IS NULL OR legacy_employee_id IS NULL OR organization_id IS NULL) END, NULL
  UNION ALL SELECT 'D13','nulls','NULL employee_id, legacy_employee_id or organization_id in call_recordings','check',false,
         CASE WHEN (SELECT ok FROM gr) IS TRUE THEN (SELECT count(*) FROM public.call_recordings WHERE employee_id IS NULL OR legacy_employee_id IS NULL OR organization_id IS NULL) END, NULL
  UNION ALL SELECT 'D14','dups','duplicate employee UUIDs','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM (SELECT 1 FROM public.employees WHERE employee_id IS NOT NULL GROUP BY employee_id HAVING count(*) > 1) d) END, NULL
  UNION ALL SELECT 'D15','dups','duplicate legacy employee ids','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM (SELECT 1 FROM public.employees WHERE legacy_employee_id IS NOT NULL GROUP BY legacy_employee_id HAVING count(*) > 1) d) END, NULL
  UNION ALL SELECT 'D16','dups','duplicate (employee_id, organization_id) or (legacy_employee_id, organization_id) pairs','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM (SELECT 1 FROM public.employees GROUP BY employee_id, organization_id HAVING count(*) > 1) d)
                                                  + (SELECT count(*) FROM (SELECT 1 FROM public.employees GROUP BY legacy_employee_id, organization_id HAVING count(*) > 1) d) END, NULL
  UNION ALL SELECT 'D17','dups','nil (all-zero) employee UUID','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees WHERE employee_id = '00000000-0000-0000-0000-000000000000'::uuid) END, NULL
  UNION ALL SELECT 'D20','manager','manager UUID set but legacy manager id not (or the reverse)','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees WHERE (manager_employee_id IS NULL) <> (legacy_manager_employee_id IS NULL)) END, NULL
  UNION ALL SELECT 'D21','manager','manager UUID points at no employee (missing)','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees x WHERE x.manager_employee_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.employee_id = x.manager_employee_id)) END, NULL
  UNION ALL SELECT 'D22','manager','legacy manager id points at no employee (missing)','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees x WHERE x.legacy_manager_employee_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.legacy_employee_id = x.legacy_manager_employee_id)) END, NULL
  UNION ALL SELECT 'D23','manager','manager UUID belongs to another organization','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees x WHERE EXISTS
              (SELECT 1 FROM public.employees m WHERE m.employee_id = x.manager_employee_id AND m.organization_id <> x.organization_id)) END, NULL
  UNION ALL SELECT 'D24','manager','legacy manager id belongs to another organization','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees x WHERE EXISTS
              (SELECT 1 FROM public.employees m WHERE m.legacy_employee_id = x.legacy_manager_employee_id AND m.organization_id <> x.organization_id)) END, NULL
  UNION ALL SELECT 'D25','manager','UUID and legacy manager both resolve but to different employees','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees x
              WHERE x.manager_employee_id IS NOT NULL AND x.legacy_manager_employee_id IS NOT NULL
                AND EXISTS (SELECT 1 FROM public.employees a WHERE a.employee_id = x.manager_employee_id)
                AND EXISTS (SELECT 1 FROM public.employees b WHERE b.legacy_employee_id = x.legacy_manager_employee_id)
                AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.employee_id = x.manager_employee_id
                                  AND m.legacy_employee_id = x.legacy_manager_employee_id)) END, NULL
  UNION ALL SELECT 'D26','manager','employee is their own manager (UUID)','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees WHERE manager_employee_id = employee_id) END, NULL
  UNION ALL SELECT 'D27','manager','employee is their own manager (legacy id)','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees WHERE legacy_manager_employee_id = legacy_employee_id) END, NULL
  UNION ALL SELECT 'D28','manager','TOTAL: any manager link not tied to ONE same-organization employee by BOTH ids','check',false,
         CASE WHEN (SELECT ok FROM ge) IS TRUE THEN (SELECT count(*) FROM public.employees x
              WHERE (x.manager_employee_id IS NOT NULL OR x.legacy_manager_employee_id IS NOT NULL)
                AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.employee_id = x.manager_employee_id
                                  AND m.legacy_employee_id = x.legacy_manager_employee_id AND m.organization_id = x.organization_id)) END, NULL
  UNION ALL SELECT 'D30','recording','recording employee UUID points at no employee (missing)','check',false,
         CASE WHEN (SELECT ok FROM gr) IS TRUE THEN (SELECT count(*) FROM public.call_recordings r
              WHERE NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.employee_id = r.employee_id)) END, NULL
  UNION ALL SELECT 'D31','recording','recording legacy employee id points at no employee (missing)','check',false,
         CASE WHEN (SELECT ok FROM gr) IS TRUE THEN (SELECT count(*) FROM public.call_recordings r
              WHERE NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.legacy_employee_id = r.legacy_employee_id)) END, NULL
  UNION ALL SELECT 'D32','recording','recording employee UUID belongs to another organization','check',false,
         CASE WHEN (SELECT ok FROM gr) IS TRUE THEN (SELECT count(*) FROM public.call_recordings r WHERE EXISTS
              (SELECT 1 FROM public.employees e WHERE e.employee_id = r.employee_id AND e.organization_id <> r.organization_id)) END, NULL
  UNION ALL SELECT 'D33','recording','recording legacy employee id belongs to another organization','check',false,
         CASE WHEN (SELECT ok FROM gr) IS TRUE THEN (SELECT count(*) FROM public.call_recordings r WHERE EXISTS
              (SELECT 1 FROM public.employees e WHERE e.legacy_employee_id = r.legacy_employee_id AND e.organization_id <> r.organization_id)) END, NULL
  UNION ALL SELECT 'D34','recording','UUID and legacy id both resolve but to different employees','check',false,
         CASE WHEN (SELECT ok FROM gr) IS TRUE THEN (SELECT count(*) FROM public.call_recordings r
              WHERE EXISTS (SELECT 1 FROM public.employees a WHERE a.employee_id = r.employee_id)
                AND EXISTS (SELECT 1 FROM public.employees b WHERE b.legacy_employee_id = r.legacy_employee_id)
                AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.employee_id = r.employee_id AND e.legacy_employee_id = r.legacy_employee_id)) END, NULL
  UNION ALL SELECT 'D35','recording','TOTAL: any recording not tied to ONE same-organization employee by BOTH ids','check',false,
         CASE WHEN (SELECT ok FROM gr) IS TRUE THEN (SELECT count(*) FROM public.call_recordings r WHERE NOT EXISTS
              (SELECT 1 FROM public.employees e WHERE e.employee_id = r.employee_id AND e.legacy_employee_id = r.legacy_employee_id
                 AND e.organization_id = r.organization_id)) END, NULL
  UNION ALL SELECT 'D40','sequence','sequence properties: bigint, start 1, increment 1, min 1, max 2^63-1, no cycle','check',false,
         (CASE WHEN (SELECT count(*) FROM seqp) = 1 AND (SELECT typ = 'bigint' AND seqstart = 1 AND seqincrement = 1 AND seqmin = 1
                       AND seqmax = 9223372036854775807 AND NOT seqcycle FROM seqp) THEN 0 ELSE 1 END)::bigint, NULL
  UNION ALL SELECT 'D41','sequence','next value (is_called, last_value, increment) is greater than max(legacy_employee_id)','check',false,
         CASE WHEN (SELECT ok FROM ge) IS NOT TRUE THEN NULL
              WHEN (SELECT m FROM mx) IS NULL THEN NULL
              WHEN (SELECT n FROM nxt) > (SELECT m FROM mx) THEN 0 ELSE 1 END, NULL
  UNION ALL SELECT 'D42','sequence','next value is not past the sequence maximum (not exhausted)','check',false,
         (CASE WHEN (SELECT n FROM nxt) <= (SELECT seqmax FROM seqp) THEN 0 ELSE 1 END)::bigint, NULL
  UNION ALL SELECT 'D43','sequence','sequence state (numbers only)','info',false,NULL::bigint,
         'last_value=' || (SELECT last_value FROM seqv) || '; is_called=' || (SELECT is_called FROM seqv)
         || '; max_legacy_id=' || CASE WHEN (SELECT ok FROM vis) THEN coalesce((SELECT m::text FROM mx),'none') ELSE 'UNAVAILABLE' END),
final AS (
  SELECT id, area, descr,
         CASE WHEN na THEN 'N/A' WHEN kind = 'info' THEN 'INFO' WHEN failing IS NULL THEN 'BLOCKED'
              WHEN failing = 0 THEN 'PASS' ELSE 'FAIL' END AS status, failing, detail
    FROM checks)
SELECT * FROM final
UNION ALL
SELECT 'Z99','overall','PASS only if no check is FAIL or BLOCKED (INFO and N/A never count as PASS)',
       CASE WHEN count(*) FILTER (WHERE status IN ('FAIL','BLOCKED')) = 0 THEN 'PASS' ELSE 'FAIL' END,
       count(*) FILTER (WHERE status IN ('FAIL','BLOCKED')), NULL FROM final
ORDER BY 1;
\else
SELECT 'D00' AS id, 'scope' AS area, 'required tables, columns and identity sequence exist in the clone' AS descr,
       'FAIL' AS status, 1::bigint AS failing, :'missing_list' AS detail
UNION ALL SELECT 'Z99','overall','verification could not run','FAIL',1,'see D00';
\endif
ROLLBACK;
