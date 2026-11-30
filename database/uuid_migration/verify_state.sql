-- =============================================================================
-- verify_state.sql  -  report the employee-id state of ONE database (changes no table, no data)
--
-- Works in every state: original BIGINT schema, after 015, after 016, after 017. It auto-detects the
-- state and reports (1) column types, (2) every constraint on employees/call_recordings with its key
-- columns, referenced columns, validation, deferrability and actions, (3) indexes, (4) triggers,
-- (5) RLS flags and policies, (6) privileges, sizes, (7) per-organization counts and integrity checks
-- for the synthetic test organizations (exact counts, never n_live_tup).
--
-- Counts need the tenant setting because FORCE ROW LEVEL SECURITY also binds the owner. This script
-- sets the setting for the SESSION only, to the known TEST organizations, and clears it at the end.
--
--   psql -X -v ON_ERROR_STOP=1 -v expected_database=ai_call_uuid_migration_test \
--        -h localhost -p 5432 -U m1s_migrator -d ai_call_uuid_migration_test -f database/uuid_migration/verify_state.sql
-- Optional: -v orgs=uuidtest_org_a,uuidtest_org_b  (default shown). Any "check = 0" row that is not 0 is a failure
-- except where marked EXPECTED in the label.
-- =============================================================================
\set ON_ERROR_STOP on
\pset pager off
\pset null '<null>'
\if :{?orgs}
\else
\set orgs uuidtest_org_a,uuidtest_org_b
\endif
SELECT set_config('uuid_migration.expected_database', :'expected_database', false) AS expected_database \gset
SELECT set_config('uuid_migration.orgs', :'orgs', false) AS orgs_list \gset

DO $guard$
BEGIN
    IF current_database() <> current_setting('uuid_migration.expected_database') THEN
        RAISE EXCEPTION 'VERIFY REFUSED: connected to %, expected %', current_database(), current_setting('uuid_migration.expected_database');
    END IF;
END
$guard$;

SELECT CASE
         WHEN EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id' AND NOT attisdropped) THEN 'AFTER_017 (cutover applied)'
         WHEN EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'employee_uuid' AND NOT attisdropped) THEN
              CASE WHEN (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'employee_uuid') THEN 'AFTER_016 (expand + backfill)' ELSE 'AFTER_015 (expand only)' END
         ELSE 'ORIGINAL (BIGINT)' END AS detected_state,
       current_database() AS database, current_user AS connected_as,
       (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
       version() AS server_version;

\echo '--- 1. columns'
SELECT c.relname AS table_name, a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS type,
       a.attnotnull AS not_null, a.attidentity AS identity, pg_get_expr(d.adbin, d.adrelid) AS default_expr
FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE c.oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass) AND a.attnum > 0 AND NOT a.attisdropped
  AND (a.attname ~ 'employee' OR a.attname IN ('user_id', 'organization_id', 'recording_id', 'employee_code'))
ORDER BY c.relname, a.attnum;

\echo '--- 2. constraints (key columns, referenced columns, validated, deferrable, deferred, delete/update action)'
SELECT c.conrelid::regclass AS table_name, c.conname, c.contype AS kind,
       (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS columns,
       c.confrelid::regclass AS references_table,
       (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) AS referenced_columns,
       c.convalidated AS validated, c.condeferrable AS deferrable, c.condeferred AS deferred, c.confdeltype AS on_delete, c.confupdtype AS on_update
FROM pg_constraint c
WHERE c.conrelid IN ('public.employees'::regclass, 'public.call_recordings'::regclass) OR c.confrelid = 'public.employees'::regclass
ORDER BY c.conrelid::regclass::text, c.contype, c.conname;

\echo '--- 3. indexes'
SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('employees', 'call_recordings') ORDER BY tablename, indexname;

\echo '--- 4. triggers (non-internal)'
SELECT tgrelid::regclass AS table_name, tgname, tgenabled AS enabled, pg_get_triggerdef(oid) AS definition
FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('public.employees'::regclass, 'public.call_recordings'::regclass) ORDER BY 1, 2;

\echo '--- 5. row-level security'
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced,
       (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies, pg_get_userbyid(c.relowner) AS owner
FROM pg_class c WHERE c.oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass) ORDER BY 1;

\echo '--- 6. privileges, sizes, functions that mention the employee id columns'
SELECT c.oid::regclass AS object, c.relkind AS kind, coalesce(c.relacl::text, '<default>') AS acl,
       CASE WHEN c.relkind = 'r' THEN pg_size_pretty(pg_table_size(c.oid)) || ' table / ' || pg_size_pretty(pg_indexes_size(c.oid)) || ' indexes' END AS size
FROM pg_class c WHERE c.oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)
   OR c.oid = to_regclass('public.employees_employee_id_seq') ORDER BY 1;
SELECT pg_get_serial_sequence('public.employees', CASE WHEN EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id' AND NOT attisdropped) THEN 'legacy_employee_id' ELSE 'employee_id' END) AS identity_sequence_owner_column;
SELECT p.proname AS function_name, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS security_definer
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p') AND p.prosrc ~* '(employee_id|manager_employee_id|employee_uuid|manager_employee_uuid)' ORDER BY 1;

\echo '--- 7. per-organization counts and integrity checks (each "check" row must be 0 unless marked EXPECTED)'
CREATE TEMP TABLE uuid_verify_result (organization text, label text, value bigint) ON COMMIT PRESERVE ROWS;
DO $data$
DECLARE
    v_org text; v_state text;
    v_idcol text; v_mgrcol text; v_uuidcol text; v_mgruuidcol text; v_recidcol text; v_recuuidcol text;
    v_has_uuid boolean; v_n bigint; v_check record;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id' AND NOT attisdropped) THEN
        v_state := 'cut'; v_idcol := 'legacy_employee_id'; v_mgrcol := 'legacy_manager_employee_id'; v_uuidcol := 'employee_id'; v_mgruuidcol := 'manager_employee_id';
        v_recidcol := 'legacy_employee_id'; v_recuuidcol := 'employee_id';
    ELSIF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'employee_uuid' AND NOT attisdropped) THEN
        v_state := 'expanded'; v_idcol := 'employee_id'; v_mgrcol := 'manager_employee_id'; v_uuidcol := 'employee_uuid'; v_mgruuidcol := 'manager_employee_uuid';
        v_recidcol := 'employee_id'; v_recuuidcol := 'employee_uuid';
    ELSE
        v_state := 'original'; v_idcol := 'employee_id'; v_mgrcol := 'manager_employee_id';
        v_recidcol := 'employee_id';
    END IF;
    v_has_uuid := v_state <> 'original';

    FOREACH v_org IN ARRAY string_to_array(current_setting('uuid_migration.orgs'), ',') LOOP
        PERFORM set_config('app.current_organization_id', v_org, false);
        EXECUTE 'SELECT count(*) FROM public.employees' INTO v_n;
        INSERT INTO uuid_verify_result VALUES (v_org, 'employees', v_n);
        EXECUTE format('SELECT count(*) FROM public.employees WHERE %I IS NOT NULL', v_mgrcol) INTO v_n;
        INSERT INTO uuid_verify_result VALUES (v_org, 'employees with a manager', v_n);
        EXECUTE 'SELECT count(*) FROM public.call_recordings' INTO v_n;
        INSERT INTO uuid_verify_result VALUES (v_org, 'recordings', v_n);
        EXECUTE 'SELECT count(*) FROM public.employees WHERE user_id IS NULL' INTO v_n;
        INSERT INTO uuid_verify_result VALUES (v_org, 'employees without a login', v_n);

        -- checks valid in every state (BIGINT relationship)
        FOR v_check IN SELECT * FROM (VALUES
            ('check: manager orphan (legacy id)',        format('SELECT count(*) FROM public.employees e WHERE e.%1$I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.%2$I = e.%1$I AND m.organization_id = e.organization_id)', v_mgrcol, v_idcol)),
            ('check: recording orphan (legacy id)',      format('SELECT count(*) FROM public.call_recordings r WHERE NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.%1$I = r.%2$I AND e.organization_id = r.organization_id)', v_idcol, v_recidcol)),
            ('check: employee manages themselves',       format('SELECT count(*) FROM public.employees e WHERE e.%1$I = e.%2$I', v_mgrcol, v_idcol)),
            ('check: duplicate employee codes',          'SELECT count(*) FROM (SELECT employee_code FROM public.employees GROUP BY employee_code HAVING count(*) > 1) d'),
            ('check: employee user in another organization', 'SELECT count(*) FROM public.employees e JOIN public.users u ON u.user_id = e.user_id WHERE u.organization_id <> e.organization_id')
        ) AS t(label, q) LOOP
            EXECUTE v_check.q INTO v_n;
            INSERT INTO uuid_verify_result VALUES (v_org, v_check.label, v_n);
        END LOOP;

        IF v_has_uuid THEN
            INSERT INTO uuid_verify_result VALUES (v_org, 'UUIDs missing on employees' || CASE WHEN v_state = 'expanded' THEN ' (EXPECTED > 0 after 015 only)' ELSE '' END,
                (SELECT count(*) FROM public.employees WHERE false) + 0);
            EXECUTE format('SELECT count(*) FROM public.employees WHERE %I IS NULL', v_uuidcol) INTO v_n;
            UPDATE uuid_verify_result SET value = v_n WHERE organization = v_org AND label LIKE 'UUIDs missing on employees%';
            FOR v_check IN SELECT * FROM (VALUES
                ('check: duplicate employee UUIDs',          format('SELECT count(*) FROM (SELECT %I FROM public.employees WHERE %I IS NOT NULL GROUP BY 1 HAVING count(*) > 1) d', v_uuidcol, v_uuidcol)),
                ('check: manager pair mismatch (id vs UUID)', format('SELECT count(*) FROM public.employees e LEFT JOIN public.employees m ON m.%1$I = e.%2$I AND m.organization_id = e.organization_id WHERE e.%2$I IS NOT NULL AND m.%3$I IS DISTINCT FROM e.%4$I', v_idcol, v_mgrcol, v_uuidcol, v_mgruuidcol)),
                ('check: manager UUID set without legacy id', format('SELECT count(*) FROM public.employees e WHERE (e.%I IS NULL) <> (e.%I IS NULL) AND NOT (e.%I IS NOT NULL AND e.%I IS NULL AND %L = ''expanded'')', v_mgrcol, v_mgruuidcol, v_mgrcol, v_mgruuidcol, v_state)),
                ('check: manager orphan (UUID)',             format('SELECT count(*) FROM public.employees e WHERE e.%1$I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.%2$I = e.%1$I AND m.organization_id = e.organization_id)', v_mgruuidcol, v_uuidcol)),
                ('check: recording pair mismatch (id vs UUID)', format('SELECT count(*) FROM public.call_recordings r LEFT JOIN public.employees e ON e.%1$I = r.%2$I AND e.organization_id = r.organization_id WHERE r.%3$I IS DISTINCT FROM e.%4$I', v_idcol, v_recidcol, v_recuuidcol, v_uuidcol)),
                ('check: recording orphan (UUID)',           format('SELECT count(*) FROM public.call_recordings r WHERE r.%1$I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.%2$I = r.%1$I AND e.organization_id = r.organization_id)', v_recuuidcol, v_uuidcol)),
                ('check: recordings without UUID' || CASE WHEN v_state = 'expanded' THEN ' (EXPECTED > 0 after 015 only)' ELSE '' END, format('SELECT count(*) FROM public.call_recordings WHERE %I IS NULL', v_recuuidcol))
            ) AS t(label, q) LOOP
                EXECUTE v_check.q INTO v_n;
                INSERT INTO uuid_verify_result VALUES (v_org, v_check.label, v_n);
            END LOOP;
        END IF;
    END LOOP;
    PERFORM set_config('app.current_organization_id', '', false);
END
$data$;
SELECT organization, label, value FROM uuid_verify_result ORDER BY organization, (label LIKE 'check:%'), label;
SELECT 'checks that are not 0 (excluding EXPECTED rows)' AS summary,
       count(*) FILTER (WHERE label LIKE 'check:%' AND value <> 0 AND label NOT LIKE '%EXPECTED%') AS failing_checks
FROM uuid_verify_result;
DROP TABLE uuid_verify_result;
