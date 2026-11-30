-- ============================================================================
-- Migration: 019_platform_least_privilege_grants.sql                (design D9)
-- Purpose:   Replace the broad table grants that migration 012 gave ai_call_platform with the MINIMUM privileges the
--            planned Super Admin endpoints actually need (see docs/SECURITY/platform-endpoint-permission-matrix.md).
-- Depends on: 012 (ai_call_platform and its original grants), 018 (identity helpers). PostgreSQL 18.
-- Rollback:  database/rollback/rollback_019_platform_least_privilege_grants.sql (re-applies the 012 grants).
--
-- Principles
--   * Column-level SELECT; no SELECT on users.password_hash or users.phone, none on recording storage keys/hashes.
--   * Writes only where an endpoint writes: organizations.status, users.status, organization_subscriptions limits,
--     subscription_plans, and the append-only audit_logs. NO write at all on employees, call_recordings, recording_metadata,
--     notifications, departments, categories, products, roles, permissions, role_permissions, usage_logs.
--   * Sequence USAGE only for tables the role can INSERT into (audit_logs, subscription_plans).
--   * The role still bypasses RLS only through the dedicated login (BYPASSRLS is an attribute of the login, never of this group).
--   * The tenant role ai_call_app is not touched by this migration.
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================

REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM ai_call_platform;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ai_call_platform;
GRANT USAGE ON SCHEMA public TO ai_call_platform;

-- Platform authentication (middleware) and the user / role listings: identity columns only.
GRANT SELECT (role_id, role_code, role_name) ON roles TO ai_call_platform;
GRANT SELECT (user_id, organization_id, role_id, full_name, email, status, is_email_verified, last_login_at, created_at, updated_at)
    ON users TO ai_call_platform;
-- Company Admin activation / suspension (trigger users_enforce_role_rules reads roles, granted above).
GRANT UPDATE (status, updated_at) ON users TO ai_call_platform;

-- Organizations: list / detail, and status changes.
GRANT SELECT (organization_id, company_name, organization_code, contact_person, phone, email, status, created_at, updated_at)
    ON organizations TO ai_call_platform;
GRANT UPDATE (status, updated_at) ON organizations TO ai_call_platform;

-- Subscription plans: list, create, edit / retire.
GRANT SELECT ON subscription_plans TO ai_call_platform;
GRANT INSERT (plan_code, plan_name, description, status, max_employees, monthly_audio_minutes, storage_limit_bytes,
              monthly_ai_analyses, monthly_reports, retention_days) ON subscription_plans TO ai_call_platform;
GRANT UPDATE (plan_name, description, status, max_employees, monthly_audio_minutes, storage_limit_bytes,
              monthly_ai_analyses, monthly_reports, retention_days, updated_at) ON subscription_plans TO ai_call_platform;
GRANT USAGE ON SEQUENCE subscription_plans_plan_id_seq TO ai_call_platform;

-- Organization subscriptions: read, and edit the limits only (AI processing limits endpoint).
GRANT SELECT ON organization_subscriptions TO ai_call_platform;
GRANT UPDATE (max_employees, monthly_audio_minutes, storage_limit_bytes, monthly_ai_analyses, monthly_reports,
              retention_days, updated_at) ON organization_subscriptions TO ai_call_platform;

-- Platform overview and usage: aggregate-only needs (counts and sums), nothing descriptive.
GRANT SELECT (employee_id, organization_id) ON employees TO ai_call_platform;
GRANT SELECT (recording_id, organization_id, upload_status, file_size_bytes, duration_seconds, deleted_at, created_at)
    ON call_recordings TO ai_call_platform;
GRANT SELECT (usage_log_id, organization_id, usage_type, quantity, unit, created_at) ON usage_logs TO ai_call_platform;

-- Audit: read the history (without details, ip address or user agent) and append platform events (same transaction as the change).
GRANT SELECT (audit_log_id, organization_id, actor_type, user_id, action, entity_type, entity_id, description, created_at)
    ON audit_logs TO ai_call_platform;
GRANT INSERT (organization_id, actor_type, user_id, action, entity_type, entity_id, description, details, ip_address, user_agent)
    ON audit_logs TO ai_call_platform;
GRANT USAGE ON SEQUENCE audit_logs_audit_log_id_seq TO ai_call_platform;
