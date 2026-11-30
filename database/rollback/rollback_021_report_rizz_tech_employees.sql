-- ============================================================================
-- Rollback for: 021_report_rizz_tech_employees.sql
-- Removes the Rizz Tech employee report function. No table, column, role or grant of migrations 001-020 is touched
-- (migration 021 added only this function and its EXECUTE grant, which disappear with it).
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>   (as the migration owner m1s_migrator)
-- ============================================================================
DROP FUNCTION IF EXISTS public.report_rizz_tech_employees();
