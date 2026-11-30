-- ============================================================================
-- Rollback of 020_super_admin_provisioning.sql
-- Drops the four functions, the case-insensitive organization-code index and the column users.must_change_password.
-- WARNING: dropping the column discards every "must change password" flag. Organizations, users and subscriptions that were created
-- through the functions stay as they are (they are ordinary rows).
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>   (as the migration owner)
-- ============================================================================
DROP FUNCTION IF EXISTS public.platform_update_subscription(text, boolean, date, boolean, date, text);
DROP FUNCTION IF EXISTS public.platform_assign_subscription(text, bigint, date, date, text);
DROP FUNCTION IF EXISTS public.platform_create_organization(text, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.platform_provisioning_caller_ok();
ALTER TABLE public.users DROP COLUMN IF EXISTS must_change_password;
DROP INDEX IF EXISTS public.uq_organizations_code_lower;
