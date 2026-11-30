-- =============================================================================
-- script_a_catalog.sql - READ-ONLY catalog verification of the employee UUID/BIGINT cutover (post-017).
--
-- Run (psql 13+ client, PostgreSQL 18 server). No row data is read: catalogs only.
--   psql -X -w --csv -v ON_ERROR_STOP=1 -v scope=live|clone [-v md5_protect=.. -v md5_sync_mgr=.. -v md5_sync_rec=..
--        -v md5_updated_at=.. -v golden_chk=..] -f script_a_catalog.sql
-- scope=clone marks role/ACL/owner-dependent checks N/A (a --no-owner --no-acl restore drops them).
-- Statuses: PASS | FAIL | BLOCKED (could not run: e.g. an input was not supplied) | INFO | N/A.
-- Z99 is PASS only if no check is FAIL or BLOCKED. INFO and N/A never count as PASS.
-- Every missing object produces a FAIL row; nothing here can crash on a missing table.
-- =============================================================================
\set ON_ERROR_STOP on
\pset pager off
\if :{?scope}
\else
\set scope live
\endif
\if :{?md5_protect}
\else
\set md5_protect UNSET
\endif
\if :{?md5_sync_mgr}
\else
\set md5_sync_mgr UNSET
\endif
\if :{?md5_sync_rec}
\else
\set md5_sync_rec UNSET
\endif
\if :{?md5_updated_at}
\else
\set md5_updated_at UNSET
\endif
\if :{?golden_chk}
\else
\set golden_chk UNSET
\endif
\set cast_re '''::(text|character varying|varchar|bigint|integer|uuid)([[]])?'''
\set strip_re '''[() ]|public[.]'''

BEGIN READ ONLY;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '3s';
SET LOCAL search_path = pg_catalog;

WITH
tenant(tbl) AS (VALUES ('organizations'),('users'),('departments'),('employees'),('call_categories'),
  ('product_services'),('call_recordings'),('recording_metadata'),('audit_logs'),('notifications'),
  ('organization_subscriptions'),('usage_logs')),
tt AS (SELECT t.tbl, c.oid, c.relrowsecurity AS rls, c.relforcerowsecurity AS frls
         FROM tenant t LEFT JOIN pg_class c ON c.relnamespace = 'public'::regnamespace
          AND c.relname = t.tbl AND c.relkind IN ('r','p')),

-- ---------- policies (012: 26, all TO PUBLIC) ----------
exp_pol(tbl, pol, cmd, permissive, qual, chk) AS (
  SELECT t.tbl, t.tbl || k.suffix, '*', k.perm,
         'organization_id=app_current_organization_id', 'organization_id=app_current_organization_id'
    FROM (VALUES ('organizations'),('users'),('departments'),('employees'),('call_categories'),
                 ('product_services'),('call_recordings'),('recording_metadata'),('audit_logs'),
                 ('organization_subscriptions'),('usage_logs')) t(tbl)
   CROSS JOIN (VALUES ('_tenant_guard', false), ('_tenant_access', true)) k(suffix, perm)
  UNION ALL SELECT 'notifications','notifications_tenant_guard','*',false,'organization_id=app_current_organization_id','organization_id=app_current_organization_id'
  UNION ALL SELECT 'notifications','notifications_select_own','r',true,'recipient_user_id=app_current_user_id',NULL
  UNION ALL SELECT 'notifications','notifications_update_own','w',true,'recipient_user_id=app_current_user_id','recipient_user_id=app_current_user_id'
  UNION ALL SELECT 'notifications','notifications_insert_same_org','a',true,NULL,'organization_id=app_current_organization_id'),
pol_eval AS (
  SELECT x.tbl, x.pol,
    concat_ws(', ',
      CASE WHEN p.oid IS NULL THEN 'missing' END,
      CASE WHEN p.oid IS NOT NULL AND p.polcmd::text <> x.cmd THEN 'command ' || p.polcmd::text END,
      CASE WHEN p.oid IS NOT NULL AND p.polpermissive <> x.permissive THEN 'permissive/restrictive mode differs' END,
      CASE WHEN p.oid IS NOT NULL AND p.polroles <> ARRAY[0::oid] THEN 'roles are not PUBLIC' END,
      CASE WHEN p.oid IS NOT NULL AND pn.q IS DISTINCT FROM x.qual THEN 'USING=' || coalesce(pn.q,'none') END,
      CASE WHEN p.oid IS NOT NULL AND pn.c IS DISTINCT FROM x.chk THEN 'CHECK=' || coalesce(pn.c,'none') END) AS why
    FROM exp_pol x
    LEFT JOIN pg_policy p ON p.polrelid = to_regclass('public.' || x.tbl) AND p.polname = x.pol
    LEFT JOIN LATERAL (SELECT
        lower(regexp_replace(regexp_replace(pg_get_expr(p.polqual, p.polrelid), :cast_re, '', 'g'), :strip_re, '', 'g')) AS q,
        lower(regexp_replace(regexp_replace(pg_get_expr(p.polwithcheck, p.polrelid), :cast_re, '', 'g'), :strip_re, '', 'g')) AS c) pn ON true),

-- ---------- constraints: complete inventory (005/006 + 015-017) ----------
exp_con(rel, name, kind, cols, refrel, refcols, defn) AS (VALUES
  ('employees','employees_pkey','p',ARRAY['employee_id']::text[],NULL::text,NULL::text[],NULL::text),
  ('employees','uq_employees_id_org','u',ARRAY['employee_id','organization_id']::text[],NULL,NULL,NULL),
  ('employees','uq_employees_user_id','u',ARRAY['user_id']::text[],NULL,NULL,NULL),
  ('employees','uq_employees_legacy_employee_id','u',ARRAY['legacy_employee_id']::text[],NULL,NULL,NULL),
  ('employees','uq_employees_legacy_id_org','u',ARRAY['legacy_employee_id','organization_id']::text[],NULL,NULL,NULL),
  ('employees','fk_employees_organization','f',ARRAY['organization_id']::text[],'organizations',ARRAY['organization_id']::text[],NULL),
  ('employees','fk_employees_department_same_org','f',ARRAY['department_id','organization_id']::text[],'departments',ARRAY['department_id','organization_id']::text[],NULL),
  ('employees','fk_employees_user_same_org','f',ARRAY['user_id','organization_id']::text[],'users',ARRAY['user_id','organization_id']::text[],NULL),
  ('employees','fk_employees_manager_same_org','f',ARRAY['manager_employee_id','organization_id']::text[],'employees',ARRAY['employee_id','organization_id']::text[],NULL),
  ('employees','fk_employees_legacy_manager_same_org','f',ARRAY['legacy_manager_employee_id','organization_id']::text[],'employees',ARRAY['legacy_employee_id','organization_id']::text[],NULL),
  ('employees','chk_employees_not_own_manager','c',NULL,NULL,NULL,'checkmanager_employee_idisnullormanager_employee_id<>employee_id'),
  ('employees','chk_employees_not_own_legacy_manager','c',NULL,NULL,NULL,'checklegacy_manager_employee_idisnullorlegacy_manager_employee_id<>legacy_employee_id'),
  ('call_recordings','call_recordings_pkey','p',ARRAY['recording_id']::text[],NULL,NULL,NULL),
  ('call_recordings','uq_call_recordings_id_org','u',ARRAY['recording_id','organization_id']::text[],NULL,NULL,NULL),
  ('call_recordings','uq_call_recordings_storage_object','u',ARRAY['storage_bucket','storage_key']::text[],NULL,NULL,NULL),
  ('call_recordings','fk_call_recordings_organization','f',ARRAY['organization_id']::text[],'organizations',ARRAY['organization_id']::text[],NULL),
  ('call_recordings','fk_call_recordings_employee_same_org','f',ARRAY['employee_id','organization_id']::text[],'employees',ARRAY['employee_id','organization_id']::text[],NULL),
  ('call_recordings','fk_call_recordings_legacy_employee_same_org','f',ARRAY['legacy_employee_id','organization_id']::text[],'employees',ARRAY['legacy_employee_id','organization_id']::text[],NULL),
  ('call_recordings','fk_call_recordings_category_same_org','f',ARRAY['category_id','organization_id']::text[],'call_categories',ARRAY['category_id','organization_id']::text[],NULL),
  ('call_recordings','fk_call_recordings_product_service_same_org','f',ARRAY['product_service_id','organization_id']::text[],'product_services',ARRAY['product_service_id','organization_id']::text[],NULL),
  ('call_recordings','fk_call_recordings_uploader_same_org','f',ARRAY['uploaded_by_user_id','organization_id']::text[],'users',ARRAY['user_id','organization_id']::text[],NULL),
  ('call_recordings','fk_call_recordings_deleted_by_same_org','f',ARRAY['deleted_by_user_id','organization_id']::text[],'users',ARRAY['user_id','organization_id']::text[],NULL)
  UNION ALL SELECT 'employees','chk_employees_' || n,'c',NULL::text[],NULL::text,NULL::text[],NULL::text
    FROM unnest(ARRAY['code_not_empty','name_not_empty','designation_not_blank','status']) n
  UNION ALL SELECT 'call_recordings','chk_call_recordings_' || n,'c',NULL::text[],NULL::text,NULL::text[],NULL::text
    FROM unnest(ARRAY['filename_not_empty','customer_ref_not_blank','outcome_not_blank','consent_version_not_empty',
      'storage_provider','bucket_not_empty','storage_key_is_key','mime_type_audio','file_extension','file_size_positive',
      'sha256_format','duration_positive','upload_status','recording_status','upload_lifecycle',
      'upload_failure_reason','soft_delete']) n),
con_eval AS (
  SELECT x.rel, x.name, x.defn,
    concat_ws(', ',
      CASE WHEN c.oid IS NULL THEN 'missing' END,
      CASE WHEN c.oid IS NOT NULL AND c.contype::text <> x.kind THEN 'wrong kind ' || c.contype::text END,
      CASE WHEN c.oid IS NOT NULL AND x.cols IS NOT NULL AND cc.cols IS DISTINCT FROM x.cols THEN 'wrong columns ' || coalesce(array_to_string(cc.cols,'+'),'none') END,
      CASE WHEN c.oid IS NOT NULL AND NOT c.convalidated THEN 'NOT VALID' END,
      CASE WHEN c.oid IS NOT NULL AND NOT c.conenforced THEN 'NOT ENFORCED' END,
      CASE WHEN c.oid IS NOT NULL AND (c.condeferrable OR c.condeferred) THEN 'deferrable' END,
      CASE WHEN c.oid IS NOT NULL AND x.kind = 'f' AND (rc.relname::text IS DISTINCT FROM x.refrel OR rcc.cols IS DISTINCT FROM x.refcols) THEN 'wrong referenced table/columns' END,
      CASE WHEN c.oid IS NOT NULL AND x.kind = 'f' AND (c.confdeltype <> 'r' OR c.confupdtype <> 'a' OR c.confmatchtype <> 's') THEN 'wrong FK action/match type' END,
      CASE WHEN c.oid IS NOT NULL AND x.defn IS NOT NULL AND dn.d IS DISTINCT FROM x.defn THEN 'definition is ' || coalesce(dn.d,'none') END) AS why
    FROM exp_con x
    LEFT JOIN pg_constraint c ON c.conrelid = to_regclass('public.' || x.rel) AND c.conname = x.name
    LEFT JOIN LATERAL (SELECT array_agg(a.attname::text ORDER BY k.ord) AS cols
        FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) cc ON true
    LEFT JOIN pg_class rc ON rc.oid = c.confrelid
    LEFT JOIN LATERAL (SELECT array_agg(a.attname::text ORDER BY k.ord) AS cols
        FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) rcc ON true
    LEFT JOIN LATERAL (SELECT lower(regexp_replace(regexp_replace(pg_get_constraintdef(c.oid), :cast_re, '', 'g'), :strip_re, '', 'g')) AS d) dn ON true),

-- ---------- the 21 other CHECKs: tokens required by migrations 005/006 ----------
exp_chk(rel, name, toks) AS (VALUES
  ('employees','chk_employees_code_not_empty',ARRAY['employee_code','length','trim','>0']::text[]),
  ('employees','chk_employees_name_not_empty',ARRAY['full_name','length','trim','>0']::text[]),
  ('employees','chk_employees_designation_not_blank',ARRAY['designation','isnull','length','trim','>0']::text[]),
  ('employees','chk_employees_status',ARRAY['employment_status','''active''','''inactive''']::text[]),
  ('call_recordings','chk_call_recordings_filename_not_empty',ARRAY['original_filename','length','trim','>0']::text[]),
  ('call_recordings','chk_call_recordings_customer_ref_not_blank',ARRAY['customer_reference','isnull','length','trim','>0']::text[]),
  ('call_recordings','chk_call_recordings_outcome_not_blank',ARRAY['call_outcome','isnull','length','trim','>0']::text[]),
  ('call_recordings','chk_call_recordings_consent_version_not_empty',ARRAY['consent_version','length','trim','>0']::text[]),
  ('call_recordings','chk_call_recordings_storage_provider',ARRAY['storage_provider','''rustfs''','''aws_s3''']::text[]),
  ('call_recordings','chk_call_recordings_bucket_not_empty',ARRAY['storage_bucket','length','trim','>0']::text[]),
  ('call_recordings','chk_call_recordings_storage_key_is_key',ARRAY['storage_key','length','trim','>0','!~*','^[a-z][a-z0-9+.-]*://']::text[]),
  ('call_recordings','chk_call_recordings_mime_type_audio',ARRAY['mime_type','~','^audio/[a-z0-9.+-]+$']::text[]),
  ('call_recordings','chk_call_recordings_file_extension',ARRAY['file_extension','''mp3''','''wav''','''m4a''','''aac''']::text[]),
  ('call_recordings','chk_call_recordings_file_size_positive',ARRAY['file_size_bytes','isnull','>0']::text[]),
  ('call_recordings','chk_call_recordings_sha256_format',ARRAY['file_sha256','isnull','^[0-9a-f]{64}$']::text[]),
  ('call_recordings','chk_call_recordings_duration_positive',ARRAY['duration_seconds','isnull','>0']::text[]),
  ('call_recordings','chk_call_recordings_upload_status',ARRAY['upload_status','''uploading''','''uploaded''','''failed''']::text[]),
  ('call_recordings','chk_call_recordings_recording_status',ARRAY['recording_status','isnull','''uploaded''','''validating''','''queued''','''transcribing''','''analysing''','''completed''','''failed''']::text[]),
  ('call_recordings','chk_call_recordings_upload_lifecycle',ARRAY['upload_status','''uploaded''','uploaded_atisnotnull','file_size_bytesisnotnull','file_sha256isnotnull','recording_statusisnotnull','recording_statusisnull','<>']::text[]),
  ('call_recordings','chk_call_recordings_upload_failure_reason',ARRAY['upload_status','''failed''','upload_failure_reasonisnull']::text[]),
  ('call_recordings','chk_call_recordings_soft_delete',ARRAY['deleted_atisnull=deleted_by_user_idisnull']::text[])),
chk_eval AS (
  SELECT x.rel, x.name, md5(dn.d) AS h,
    CASE WHEN c.oid IS NULL THEN 'missing'
         WHEN EXISTS (SELECT 1 FROM unnest(x.toks) t WHERE position(t IN dn.d) = 0)
           THEN 'lacks token(s): ' || (SELECT string_agg(t, ' ') FROM unnest(x.toks) t WHERE position(t IN dn.d) = 0) END AS tok_why
    FROM exp_chk x
    LEFT JOIN pg_constraint c ON c.conrelid = to_regclass('public.' || x.rel) AND c.conname = x.name AND c.contype::text = 'c'
    LEFT JOIN LATERAL (SELECT lower(regexp_replace(regexp_replace(pg_get_constraintdef(c.oid), :cast_re, '', 'g'), :strip_re, '', 'g')) AS d) dn ON true),
-- strict golden parser: exactly 21 entries "name=hash", no empty segment, no extra component, no whitespace
golden_raw AS (
  SELECT u.ord, u.e, string_to_array(u.e, '=') AS parts
    FROM unnest(CASE WHEN :'golden_chk' = 'UNSET' THEN NULL::text[]
                     ELSE string_to_array(:'golden_chk', ';') END) WITH ORDINALITY AS u(e, ord)),
golden AS (
  SELECT ord, e, parts,
         (coalesce(cardinality(parts), 0) = 2
          AND parts[1] ~ '^[a-z][a-z0-9_]*$'
          AND parts[2] ~ '^[0-9a-f]{32}$') AS well_formed
    FROM golden_raw),
golden_stat AS (
  SELECT count(*) AS n,
         count(*) FILTER (WHERE NOT well_formed) AS malformed,
         count(*) FILTER (WHERE well_formed AND parts[1] NOT IN (SELECT name FROM exp_chk)) AS unexpected,
         count(*) FILTER (WHERE well_formed) - count(DISTINCT parts[1]) FILTER (WHERE well_formed) AS duplicates
    FROM golden),

-- ---------- indexes: complete inventory ----------
exp_idx(tbl, name, uniq, prim, keys, opts, pred) AS (VALUES
  ('employees','employees_pkey',true,true,ARRAY['employee_id']::text[],'0',NULL::text),
  ('employees','uq_employees_id_org',true,false,ARRAY['employee_id','organization_id']::text[],'0 0',NULL),
  ('employees','uq_employees_user_id',true,false,ARRAY['user_id']::text[],'0',NULL),
  ('employees','uq_employees_legacy_employee_id',true,false,ARRAY['legacy_employee_id']::text[],'0',NULL),
  ('employees','uq_employees_legacy_id_org',true,false,ARRAY['legacy_employee_id','organization_id']::text[],'0 0',NULL),
  ('employees','uq_employees_org_code',true,false,ARRAY['organization_id','loweremployee_code']::text[],'0 0',NULL),
  ('employees','idx_employees_employee_code_lower',false,false,ARRAY['loweremployee_code']::text[],'0',NULL),
  ('employees','idx_employees_org_department',false,false,ARRAY['organization_id','department_id']::text[],'0 0',NULL),
  ('employees','idx_employees_org_manager',false,false,ARRAY['organization_id','manager_employee_id']::text[],'0 0','manager_employee_idisnotnull'),
  ('employees','idx_employees_org_legacy_manager',false,false,ARRAY['organization_id','legacy_manager_employee_id']::text[],'0 0','legacy_manager_employee_idisnotnull'),
  ('call_recordings','call_recordings_pkey',true,true,ARRAY['recording_id']::text[],'0',NULL),
  ('call_recordings','uq_call_recordings_id_org',true,false,ARRAY['recording_id','organization_id']::text[],'0 0',NULL),
  ('call_recordings','uq_call_recordings_storage_object',true,false,ARRAY['storage_bucket','storage_key']::text[],'0 0',NULL),
  ('call_recordings','idx_call_recordings_org_employee_date',false,false,ARRAY['organization_id','employee_id','recording_date','recording_id']::text[],'0 0 3 3',NULL),
  ('call_recordings','idx_call_recordings_org_legacy_employee_date',false,false,ARRAY['organization_id','legacy_employee_id','recording_date','recording_id']::text[],'0 0 3 3',NULL),
  ('call_recordings','idx_call_recordings_org_date',false,false,ARRAY['organization_id','recording_date','recording_id']::text[],'0 3 3',NULL),
  ('call_recordings','idx_call_recordings_org_status',false,false,ARRAY['organization_id','recording_status','created_at']::text[],'0 0 0','recording_statusisnotnull'),
  ('call_recordings','idx_call_recordings_org_upload_incomplete',false,false,ARRAY['organization_id','upload_status','created_at']::text[],'0 0 0','upload_status<>''uploaded'''),
  ('call_recordings','idx_call_recordings_org_sha256',false,false,ARRAY['organization_id','file_sha256']::text[],'0 0','file_sha256isnotnull'),
  ('call_recordings','idx_call_recordings_org_uploader',false,false,ARRAY['organization_id','uploaded_by_user_id']::text[],'0 0',NULL),
  ('call_recordings','idx_call_recordings_org_deleted_by',false,false,ARRAY['organization_id','deleted_by_user_id']::text[],'0 0','deleted_by_user_idisnotnull'),
  ('call_recordings','idx_call_recordings_org_category',false,false,ARRAY['organization_id','category_id']::text[],'0 0',NULL),
  ('call_recordings','idx_call_recordings_org_product_service',false,false,ARRAY['organization_id','product_service_id']::text[],'0 0',NULL),
  ('call_recordings','idx_call_recordings_retention_due',false,false,ARRAY['retention_expires_at']::text[],'0','deleted_atisnullandretention_expires_atisnotnull')),
idx_eval AS (
  SELECT x.tbl, x.name,
    concat_ws(', ',
      CASE WHEN i.indexrelid IS NULL THEN 'missing' END,
      CASE WHEN i.indexrelid IS NOT NULL AND NOT (i.indisvalid AND i.indisready AND i.indislive) THEN 'INVALID' END,
      CASE WHEN i.indexrelid IS NOT NULL AND i.indisunique <> x.uniq THEN 'unique flag differs' END,
      CASE WHEN i.indexrelid IS NOT NULL AND i.indisprimary <> x.prim THEN 'primary flag differs' END,
      CASE WHEN i.indexrelid IS NOT NULL AND am.amname::text <> 'btree' THEN 'method ' || am.amname::text END,
      CASE WHEN i.indexrelid IS NOT NULL AND i.indnatts <> i.indnkeyatts THEN 'has INCLUDE columns' END,
      CASE WHEN i.indexrelid IS NOT NULL AND ik.keys IS DISTINCT FROM x.keys THEN 'keys ' || coalesce(array_to_string(ik.keys,','),'none') END,
      CASE WHEN i.indexrelid IS NOT NULL AND i.indoption::text <> x.opts THEN 'sort options ' || i.indoption::text END,
      CASE WHEN i.indexrelid IS NOT NULL AND ip.p IS DISTINCT FROM x.pred THEN 'predicate ' || coalesce(ip.p,'none') END) AS why
    FROM exp_idx x
    LEFT JOIN pg_class ic ON ic.relname = x.name AND ic.relnamespace = 'public'::regnamespace AND ic.relkind = 'i'
    LEFT JOIN pg_index i ON i.indexrelid = ic.oid AND i.indrelid = to_regclass('public.' || x.tbl)
    LEFT JOIN pg_am am ON am.oid = ic.relam
    LEFT JOIN LATERAL (SELECT array_agg(lower(regexp_replace(regexp_replace(pg_get_indexdef(i.indexrelid, k.n, true), :cast_re, '', 'g'), :strip_re, '', 'g')) ORDER BY k.n) AS keys
        FROM generate_series(1, i.indnkeyatts::int) AS k(n)) ik ON true
    LEFT JOIN LATERAL (SELECT lower(regexp_replace(regexp_replace(pg_get_expr(i.indpred, i.indrelid), :cast_re, '', 'g'), :strip_re, '', 'g')) AS p) ip ON true),

-- ---------- columns ----------
exp_col(rel, col, typ, nn, ident, dflt) AS (VALUES
  ('employees','employee_id','uuid',true,'','gen_random_uuid'),
  ('employees','manager_employee_id','uuid',false,'',NULL),
  ('employees','legacy_employee_id','bigint',true,'a',NULL),
  ('employees','legacy_manager_employee_id','bigint',false,'',NULL),
  ('call_recordings','employee_id','uuid',true,'',NULL),
  ('call_recordings','legacy_employee_id','bigint',true,'',NULL)),
col_eval AS (
  SELECT x.rel, x.col,
    concat_ws(', ',
      CASE WHEN a.attnum IS NULL THEN 'missing' END,
      CASE WHEN a.attnum IS NOT NULL AND a.atttypid::regtype::text <> x.typ THEN 'type ' || a.atttypid::regtype::text END,
      CASE WHEN a.attnum IS NOT NULL AND a.attnotnull <> x.nn THEN 'NOT NULL is ' || a.attnotnull::text END,
      CASE WHEN a.attnum IS NOT NULL AND a.attidentity::text <> x.ident THEN 'identity code "' || a.attidentity::text || '"' END,
      CASE WHEN a.attnum IS NOT NULL AND a.attgenerated::text <> '' THEN 'is a generated column' END,
      CASE WHEN a.attnum IS NOT NULL AND dd.d IS DISTINCT FROM x.dflt THEN 'default ' || coalesce(dd.d,'none') END) AS why
    FROM exp_col x
    LEFT JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || x.rel) AND a.attname = x.col AND NOT a.attisdropped
    LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
    LEFT JOIN LATERAL (SELECT lower(regexp_replace(regexp_replace(pg_get_expr(ad.adbin, ad.adrelid), :cast_re, '', 'g'), :strip_re, '', 'g')) AS d) dd ON true),

-- ---------- identity sequences: pg_class -> pg_class, whole-sequence dependency (objsubid 0), identity type 'i' ----------
seq_cat AS (
  SELECT s.seqrelid, a.attname::text AS colname, s.seqtypid::regtype::text AS typ, s.seqstart, s.seqincrement,
         s.seqmin, s.seqmax, s.seqcycle, a.attidentity::text AS ident
    FROM pg_depend d
    JOIN pg_class sc ON sc.oid = d.objid AND sc.relkind = 'S'
    JOIN pg_sequence s ON s.seqrelid = sc.oid
    JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
   WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass
     AND d.objsubid = 0 AND d.refobjsubid > 0 AND d.deptype = 'i'
     AND d.refobjid = to_regclass('public.employees') AND NOT a.attisdropped),
idcols AS (
  SELECT c.relname::text AS rel, a.attname::text AS col
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
   WHERE a.attrelid IN (to_regclass('public.employees'), to_regclass('public.call_recordings'))
     AND a.attidentity::text <> '' AND NOT a.attisdropped),

-- ---------- triggers (tgtype: ROW 1, BEFORE 2, INSERT 4, UPDATE 16) ----------
exp_trg(tbl, name, fn, tgtype, cols, when_n) AS (VALUES
  ('employees','trg_employees_set_updated_at','set_updated_at',19,NULL::text[],'old.*isdistinctfromnew.*'),
  ('call_recordings','trg_call_recordings_set_updated_at','set_updated_at',19,NULL,'old.*isdistinctfromnew.*'),
  ('employees','trg_employees_protect_uuid','employees_protect_uuid',19,ARRAY['employee_id']::text[],'old.employee_idisdistinctfromnew.employee_id'),
  ('employees','trg_employees_sync_manager_link','employees_sync_manager_link',23,ARRAY['legacy_manager_employee_id','manager_employee_id']::text[],NULL),
  ('call_recordings','trg_call_recordings_sync_employee_link','call_recordings_sync_employee_link',23,ARRAY['employee_id','legacy_employee_id']::text[],NULL)),
trg_eval AS (
  SELECT x.tbl, x.name,
    concat_ws(', ',
      CASE WHEN t.oid IS NULL THEN 'missing' END,
      CASE WHEN t.oid IS NOT NULL AND t.tgenabled::text <> 'O' THEN 'not enabled (' || t.tgenabled::text || ')' END,
      CASE WHEN t.oid IS NOT NULL AND t.tgtype <> x.tgtype THEN 'timing/event/level code ' || t.tgtype::text END,
      CASE WHEN t.oid IS NOT NULL AND (p.proname::text <> x.fn OR p.pronamespace <> 'public'::regnamespace) THEN 'calls ' || p.proname::text END,
      CASE WHEN t.oid IS NOT NULL AND tc.cols IS DISTINCT FROM x.cols THEN 'UPDATE OF columns ' || coalesce(array_to_string(tc.cols,','),'none') END,
      CASE WHEN t.oid IS NOT NULL AND tw.w IS DISTINCT FROM x.when_n THEN 'WHEN ' || coalesce(tw.w,'none') END,
      CASE WHEN t.oid IS NOT NULL AND (t.tgnargs <> 0 OR t.tgconstraint <> 0 OR t.tgdeferrable OR t.tginitdeferred
                OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL) THEN 'extra trigger options' END) AS why
    FROM exp_trg x
    LEFT JOIN pg_trigger t ON t.tgrelid = to_regclass('public.' || x.tbl) AND t.tgname = x.name AND NOT t.tgisinternal
    LEFT JOIN pg_proc p ON p.oid = t.tgfoid
    LEFT JOIN LATERAL (SELECT array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C") AS cols
        FROM unnest(t.tgattr::int2[]) AS k(n) JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = k.n) tc ON true
    -- pg_get_expr() cannot deparse a WHEN clause (OLD and NEW are two relations: observed on PG 18.7), so the WHEN text is cut out of pg_get_triggerdef()
    LEFT JOIN LATERAL (SELECT lower(regexp_replace(regexp_replace(
         substring(pg_get_triggerdef(t.oid) from ' WHEN \((.*)\) EXECUTE (?:FUNCTION|PROCEDURE) '), :cast_re, '', 'g'), :strip_re, '', 'g')) AS w) tw ON true),

-- ---------- functions ----------
fn_eval AS (
  SELECT x.sig,
    concat_ws(', ',
      CASE WHEN p.oid IS NULL THEN 'missing' END,
      CASE WHEN p.oid IS NOT NULL AND p.prorettype <> 'trigger'::regtype THEN 'return type ' || p.prorettype::regtype::text END,
      CASE WHEN p.oid IS NOT NULL AND p.pronargs <> 0 THEN 'takes arguments' END,
      CASE WHEN p.oid IS NOT NULL AND l.lanname::text <> 'plpgsql' THEN 'language ' || l.lanname::text END,
      CASE WHEN p.oid IS NOT NULL AND p.prosecdef THEN 'SECURITY DEFINER' END,
      CASE WHEN p.oid IS NOT NULL AND p.provolatile::text <> 'v' THEN 'volatility ' || p.provolatile::text END,
      CASE WHEN p.oid IS NOT NULL AND p.prokind::text <> 'f' THEN 'not a plain function' END,
      CASE WHEN p.oid IS NOT NULL AND x.sp AND p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public'] THEN 'search_path ' || coalesce(array_to_string(p.proconfig,';'),'not fixed') END,
      CASE WHEN p.oid IS NOT NULL AND NOT x.sp AND p.proconfig IS NOT NULL THEN 'unexpected function settings' END) AS why,
    CASE WHEN p.oid IS NULL THEN 'missing' WHEN x.md5v = 'UNSET' THEN 'unset'
         WHEN md5(replace(p.prosrc, E'\r', '')) = x.md5v THEN 'ok' ELSE 'differs' END AS body
    FROM (VALUES ('public.employees_protect_uuid()', true, :'md5_protect'),
                 ('public.employees_sync_manager_link()', true, :'md5_sync_mgr'),
                 ('public.call_recordings_sync_employee_link()', true, :'md5_sync_rec'),
                 ('public.set_updated_at()', false, :'md5_updated_at')) x(sig, sp, md5v)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(x.sig)
    LEFT JOIN pg_language l ON l.oid = p.prolang),

checks(id, area, descr, kind, na, failing, detail) AS (
  SELECT 'C00','scope','scope variable is live or clone','check',false,
         (CASE WHEN :'scope' IN ('live','clone') THEN 0 ELSE 1 END)::bigint, 'scope=' || :'scope'
  UNION ALL SELECT 'C01','rls','all 12 expected tenant tables exist','check',false,
         count(*) FILTER (WHERE oid IS NULL), string_agg(tbl, ',') FILTER (WHERE oid IS NULL) FROM tt
  UNION ALL SELECT 'C02','rls','RLS ENABLED on all 12 tenant tables','check',false,
         count(*) FILTER (WHERE NOT coalesce(rls,false)), string_agg(tbl, ',') FILTER (WHERE NOT coalesce(rls,false)) FROM tt
  UNION ALL SELECT 'C03','rls','FORCE RLS on all 12 tenant tables','check',false,
         count(*) FILTER (WHERE NOT coalesce(frls,false)), string_agg(tbl, ',') FILTER (WHERE NOT coalesce(frls,false)) FROM tt
  UNION ALL SELECT 'C04','rls','no other public table with organization_id lacks RLS+FORCE','check',false,
         count(*), string_agg(c.relname::text, ',')
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
     AND c.relname::text NOT IN (SELECT tbl FROM tenant) AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
  UNION ALL SELECT 'C05','rls','all 26 policies exist with exact command, mode, roles, USING and CHECK','check',false,
         count(*) FILTER (WHERE why <> ''), string_agg(tbl || '.' || pol || ': ' || why, '; ') FILTER (WHERE why <> '') FROM pol_eval
  UNION ALL SELECT 'C06','rls','no unexpected policy on tenant tables','check',false,
         count(*), string_agg(c.relname::text || '.' || p.polname::text, ',')
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
   WHERE c.relnamespace = 'public'::regnamespace AND c.relname::text IN (SELECT tbl FROM tenant)
     AND NOT EXISTS (SELECT 1 FROM exp_pol x WHERE x.tbl = c.relname::text AND x.pol = p.polname::text)
  UNION ALL SELECT 'C07','constraints','keys, FKs and the 21 CHECKs exist: kind, columns, validated, enforced, targets, actions','check',false,
         count(*) FILTER (WHERE why <> '' AND defn IS NULL), string_agg(rel || '.' || name || ': ' || why, '; ') FILTER (WHERE why <> '' AND defn IS NULL) FROM con_eval
  UNION ALL SELECT 'C08','constraints','the two self-manager CHECKs have the exact expected definition','check',false,
         count(*) FILTER (WHERE why <> '' AND defn IS NOT NULL), string_agg(rel || '.' || name || ': ' || why, '; ') FILTER (WHERE why <> '' AND defn IS NOT NULL) FROM con_eval
  UNION ALL SELECT 'C09','constraints','the 21 other CHECKs contain every token required by migrations 005/006','check',false,
         count(*) FILTER (WHERE tok_why IS NOT NULL), string_agg(rel || '.' || name || ': ' || tok_why, '; ') FILTER (WHERE tok_why IS NOT NULL) FROM chk_eval
  UNION ALL SELECT 'C10','constraints','golden CHECK inventory is exactly the 21 expected names (no missing, duplicate, unexpected or malformed entry) and every hash matches','check',false,
         CASE WHEN :'golden_chk' = 'UNSET' THEN NULL ELSE
              (SELECT count(*) FROM chk_eval c WHERE NOT EXISTS (SELECT 1 FROM golden g WHERE g.well_formed AND g.parts[1] = c.name))
            + (SELECT count(*) FROM chk_eval c WHERE EXISTS (SELECT 1 FROM golden g WHERE g.well_formed AND g.parts[1] = c.name AND g.parts[2] <> c.h))
            + (SELECT count(*) FROM chk_eval WHERE h IS NULL)
            + (SELECT malformed FROM golden_stat) + (SELECT unexpected FROM golden_stat) + (SELECT duplicates FROM golden_stat)
            + (CASE WHEN (SELECT n FROM golden_stat) <> 21 THEN 1 ELSE 0 END)
            + (CASE WHEN (SELECT count(*) FROM exp_chk) <> 21 THEN 1 ELSE 0 END) END,
         'golden entries=' || (SELECT n FROM golden_stat)
  UNION ALL SELECT 'C11','constraints','no unexpected constraint on employees/call_recordings','check',false,
         count(*), string_agg(c.conname::text, ',')
    FROM pg_constraint c
   WHERE c.conrelid IN (to_regclass('public.employees'), to_regclass('public.call_recordings')) AND c.contype::text <> 'n'
     AND NOT EXISTS (SELECT 1 FROM exp_con x WHERE x.name = c.conname::text AND to_regclass('public.' || x.rel) = c.conrelid)
  UNION ALL SELECT 'C12','constraints','no NOT VALID or NOT ENFORCED constraint anywhere in public','check',false,
         count(*), string_agg(conname::text, ',') FROM pg_constraint
   WHERE connamespace = 'public'::regnamespace AND NOT (convalidated AND conenforced)
  UNION ALL SELECT 'C13','indexes','all 24 expected indexes: exist, valid, exact keys, sort options, predicate','check',false,
         count(*) FILTER (WHERE why <> ''), string_agg(tbl || '.' || name || ': ' || why, '; ') FILTER (WHERE why <> '') FROM idx_eval
  UNION ALL SELECT 'C14','indexes','no unexpected index on employees/call_recordings','check',false,
         count(*), string_agg(ic.relname::text, ',')
    FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
   WHERE i.indrelid IN (to_regclass('public.employees'), to_regclass('public.call_recordings'))
     AND ic.relname::text NOT IN (SELECT name FROM exp_idx)
  UNION ALL SELECT 'C15','indexes','no index in public is invalid, not ready or not live','check',false,
         count(*), string_agg(ic.relname::text, ',')
    FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
   WHERE ic.relnamespace = 'public'::regnamespace AND NOT (i.indisvalid AND i.indisready AND i.indislive)
  UNION ALL SELECT 'C16','columns','UUID/BIGINT columns: type, NOT NULL, identity, generated, default','check',false,
         count(*) FILTER (WHERE why <> ''), string_agg(rel || '.' || col || ': ' || why, '; ') FILTER (WHERE why <> '') FROM col_eval
  UNION ALL SELECT 'C17','columns','no pre-cutover *_uuid columns remain','check',false,
         count(*), string_agg(a.attname::text, ',')
    FROM pg_attribute a WHERE a.attrelid IN (to_regclass('public.employees'), to_regclass('public.call_recordings'))
     AND a.attname::text IN ('employee_uuid','manager_employee_uuid') AND NOT a.attisdropped
  UNION ALL SELECT 'C18','sequence','exactly one identity sequence on employees, on legacy_employee_id, with exact properties; identity columns are only employees.legacy_employee_id and call_recordings.recording_id','check',false,
         ((CASE WHEN (SELECT count(*) FROM seq_cat) <> 1 THEN 1
                ELSE (SELECT count(*) FROM seq_cat WHERE NOT (colname = 'legacy_employee_id' AND typ = 'bigint' AND seqstart = 1
                      AND seqincrement = 1 AND seqmin = 1 AND seqmax = 9223372036854775807 AND NOT seqcycle AND ident = 'a')) END)
           + (CASE WHEN (SELECT count(*) FROM idcols) <> 2 THEN 1 ELSE 0 END)
           + (SELECT count(*) FROM idcols WHERE NOT ((rel, col) IN (('employees','legacy_employee_id'),('call_recordings','recording_id')))))::bigint,
         'identity sequences on employees=' || (SELECT count(*) FROM seq_cat)
         || '; identity columns=' || coalesce((SELECT string_agg(rel || '.' || col, ',') FROM idcols), 'none')
  UNION ALL SELECT 'C19','sequence','app and platform groups have USAGE on that sequence','check',(:'scope' = 'clone'),
         ((CASE WHEN (SELECT count(*) FROM seq_cat) <> 1 THEN 1 ELSE 0 END)
          + (SELECT count(*) FROM seq_cat c CROSS JOIN (VALUES ('ai_call_app'),('ai_call_platform')) r(rn)
              WHERE NOT CASE WHEN EXISTS (SELECT 1 FROM pg_roles q WHERE q.rolname = r.rn)
                             THEN has_sequence_privilege(r.rn::name, c.seqrelid, 'USAGE') ELSE false END))::bigint, NULL
  UNION ALL SELECT 'C20','triggers','5 expected triggers: enabled, timing, events, columns, WHEN, function, no options','check',false,
         count(*) FILTER (WHERE why <> ''), string_agg(tbl || '.' || name || ': ' || why, '; ') FILTER (WHERE why <> '') FROM trg_eval
  UNION ALL SELECT 'C21','triggers','no unexpected non-internal trigger on employees/call_recordings','check',false,
         count(*), string_agg(t.tgname::text, ',')
    FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgrelid IN (to_regclass('public.employees'), to_regclass('public.call_recordings'))
     AND t.tgname::text NOT IN (SELECT name FROM exp_trg)
  UNION ALL SELECT 'C22','functions','4 trigger functions: signature, return type, plpgsql, INVOKER, VOLATILE, search_path','check',false,
         count(*) FILTER (WHERE why <> ''), string_agg(sig || ': ' || why, '; ') FILTER (WHERE why <> '') FROM fn_eval
  UNION ALL SELECT 'C23','functions','function bodies equal the repository source (md5 of body)','check',false,
         CASE WHEN count(*) FILTER (WHERE body = 'unset') > 0 THEN NULL ELSE count(*) FILTER (WHERE body <> 'ok') END,
         string_agg(sig || '=' || body, '; ') FROM fn_eval
  UNION ALL SELECT 'C24','acl','3 sync functions: ACL is exactly owner EXECUTE (no PUBLIC, no other direct grant)','check',(:'scope' = 'clone'),
         (count(*) FILTER (WHERE p.proacl IS NULL OR acl.extra > 0 OR acl.own <> 1) + (3 - count(*)))::bigint,
         string_agg(p.proname::text || ': ' || coalesce(acl.who, 'ACL missing or owner EXECUTE absent'), '; ')
           FILTER (WHERE p.proacl IS NULL OR acl.extra > 0 OR acl.own <> 1)
    FROM pg_proc p
    CROSS JOIN LATERAL (SELECT
         count(*) FILTER (WHERE NOT (a.grantee = p.proowner AND a.privilege_type = 'EXECUTE' AND NOT a.is_grantable)) AS extra,
         count(*) FILTER (WHERE a.grantee = p.proowner AND a.privilege_type = 'EXECUTE') AS own,
         string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END || ':' || a.privilege_type, ',')
           FILTER (WHERE NOT (a.grantee = p.proowner AND a.privilege_type = 'EXECUTE' AND NOT a.is_grantable)) AS who
         FROM aclexplode(p.proacl) a) acl
   WHERE p.oid IN (to_regprocedure('public.employees_protect_uuid()'), to_regprocedure('public.employees_sync_manager_link()'),
                   to_regprocedure('public.call_recordings_sync_employee_link()'))
  UNION ALL SELECT 'C25','acl','set_updated_at() keeps its default ACL (no REVOKE/GRANT in any migration)','check',(:'scope' = 'clone'),
         (count(*) FILTER (WHERE p.proacl IS NOT NULL) + (1 - count(*)))::bigint, NULL
    FROM pg_proc p WHERE p.oid = to_regprocedure('public.set_updated_at()')
  UNION ALL SELECT 'C26','owners','function owners (ACCEPTED LIMITATION: postgres expected)','info',(:'scope' = 'clone'),NULL::bigint,
         string_agg(p.proname::text || '=' || pg_get_userbyid(p.proowner)::text, ', ')
    FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.employees_protect_uuid()'), to_regprocedure('public.employees_sync_manager_link()'),
                                   to_regprocedure('public.call_recordings_sync_employee_link()'))
  UNION ALL SELECT 'C27','owners','table owners','info',(:'scope' = 'clone'),NULL::bigint,
         string_agg(c.relname::text || '=' || pg_get_userbyid(c.relowner)::text, ', ')
    FROM pg_class c WHERE c.oid IN (to_regclass('public.employees'), to_regclass('public.call_recordings'))
  UNION ALL SELECT 'Z00','scope','run identity','info',false,NULL::bigint,
         current_database() || ' as ' || current_user || ', scope=' || :'scope' || ', ' || version()),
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
ROLLBACK;
