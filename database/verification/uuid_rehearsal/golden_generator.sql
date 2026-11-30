-- golden_generator.sql - READ-ONLY. Run ONLY on a clean rehearsal database built from the repository
-- migrations (001-017), then have a human review the 21 definitions against migrations 005/006.
-- Output: one line "name=md5;name=md5;..." (21 entries) used as -v golden_chk for script_a_catalog.sql.
\set ON_ERROR_STOP on
\pset pager off
\set cast_re '''::(text|character varying|varchar|bigint|integer|uuid)([[]])?'''
\set strip_re '''[() ]|public[.]'''
BEGIN READ ONLY;
SELECT string_agg(c.conname::text || '=' ||
         md5(lower(regexp_replace(regexp_replace(pg_get_constraintdef(c.oid), :cast_re, '', 'g'), :strip_re, '', 'g'))),
       ';' ORDER BY c.conname::text) AS golden_chk
  FROM pg_constraint c
 WHERE c.contype::text = 'c'
   AND c.conrelid IN (to_regclass('public.employees'), to_regclass('public.call_recordings'))
   AND c.conname::text NOT IN ('chk_employees_not_own_manager', 'chk_employees_not_own_legacy_manager');
ROLLBACK;
