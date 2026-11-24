-- ============================================================================
-- Migration: 013_create_indexes_and_constraints.sql
-- Purpose:   Add the non-unique indexes needed by real query patterns and by
--            foreign-key checks for tables created in migrations 005-011,
--            plus two login-lookup indexes on existing tables.
-- Database:  ai_call_intelligence
-- PostgreSQL: 18
--
-- Convention used in 005-011: table migrations create PRIMARY KEY, UNIQUE,
-- CHECK and FOREIGN KEY constraints. ALL ordinary (non-unique) indexes for
-- those tables are created HERE, so duplicates are easy to review.
--
-- ALREADY EXISTING (NOT recreated here):
--   organizations  PK(organization_id), UNIQUE(organization_code),
--                  idx_organizations_company_name, idx_organizations_status
--   roles          PK(role_id), UNIQUE(role_code)
--   permissions    PK(permission_id), UNIQUE(permission_code)
--   role_permissions PK(role_id, permission_id), idx_role_permissions_permission_id
--   users          PK(user_id), uq_users_org_email (org, LOWER(email)) WHERE org NOT NULL,
--                  uq_users_platform_email (LOWER(email)) WHERE org IS NULL,
--                  idx_users_organization_id, idx_users_role_id,
--                  uq_users_id_org (user_id, organization_id)            [005]
--   departments    PK, uq_departments_org_name (org, LOWER(name)),
--                  uq_departments_id_org (department_id, organization_id) [005]
--   employees      PK, uq_employees_id_org, uq_employees_user_id,
--                  uq_employees_org_code (org, LOWER(employee_code))
--   call_recordings PK, uq_call_recordings_id_org,
--                  uq_call_recordings_storage_object (bucket, key)
--   recording_metadata PK(recording_id)  (also covers its composite FK)
--   audit_logs     PK
--   notifications  PK
--   subscription_plans PK, UNIQUE(plan_code)
--   organization_subscriptions PK, uq_organization_subscriptions_one_current
--   usage_logs     PK, uq_usage_logs_org_idempotency_key (org, idempotency_key)
--
-- CONSTRAINTS: every required PK / UNIQUE / CHECK / FOREIGN KEY constraint is
-- already defined in migrations 001-011. No further constraints are needed.
--
-- NOTE: plain CREATE INDEX (not CONCURRENTLY) so it runs inside a transaction.
-- Tables are new/small, so the short lock is acceptable. For large production
-- tables in FUTURE migrations, use CREATE INDEX CONCURRENTLY outside a
-- transaction instead.
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================


-- ============================================================================
-- Login lookups (used by auth_find_login_accounts in migration 012)
-- Existing email indexes are partial/composite and cannot serve a lookup by
-- email alone across organizations.
-- ============================================================================

CREATE INDEX idx_users_email_lower
    ON users (LOWER(email));

CREATE INDEX idx_employees_employee_code_lower
    ON employees (LOWER(employee_code));


-- ============================================================================
-- employees
-- ============================================================================

-- Department lookup + supports FK (department_id, organization_id).
CREATE INDEX idx_employees_org_department
    ON employees (organization_id, department_id);

-- Manager's team lookup (SRS §2.3) + supports manager self-FK.
CREATE INDEX idx_employees_org_manager
    ON employees (organization_id, manager_employee_id)
    WHERE manager_employee_id IS NOT NULL;


-- ============================================================================
-- call_recordings
-- ============================================================================

-- Employee recording history (newest first) + supports employee FK.
CREATE INDEX idx_call_recordings_org_employee_date
    ON call_recordings (organization_id, employee_id, recording_date DESC, recording_id DESC);

-- Organization-wide history and date-range filtering (SRS §10 filters).
CREATE INDEX idx_call_recordings_org_date
    ON call_recordings (organization_id, recording_date DESC, recording_id DESC);

-- Processing status dashboards, e.g. "calls awaiting processing" (SRS §10).
CREATE INDEX idx_call_recordings_org_status
    ON call_recordings (organization_id, recording_status, created_at)
    WHERE recording_status IS NOT NULL;

-- Incomplete / failed uploads (cleanup and failed-upload handling).
CREATE INDEX idx_call_recordings_org_upload_incomplete
    ON call_recordings (organization_id, upload_status, created_at)
    WHERE upload_status <> 'uploaded';

-- Duplicate upload detection (SRS §3 Step 3).
CREATE INDEX idx_call_recordings_org_sha256
    ON call_recordings (organization_id, file_sha256)
    WHERE file_sha256 IS NOT NULL;

-- Supports uploader FK and "uploaded by" lookups.
CREATE INDEX idx_call_recordings_org_uploader
    ON call_recordings (organization_id, uploaded_by_user_id);

-- Supports deleted-by FK.
CREATE INDEX idx_call_recordings_org_deleted_by
    ON call_recordings (organization_id, deleted_by_user_id)
    WHERE deleted_by_user_id IS NOT NULL;

-- Retention job: find live recordings whose retention period has ended.
CREATE INDEX idx_call_recordings_retention_due
    ON call_recordings (retention_expires_at)
    WHERE deleted_at IS NULL AND retention_expires_at IS NOT NULL;


-- ============================================================================
-- audit_logs
-- ============================================================================

-- Organization audit history (newest first) + supports organization FK.
CREATE INDEX idx_audit_logs_org_created
    ON audit_logs (organization_id, created_at DESC);

-- User activity history + supports user FK.
CREATE INDEX idx_audit_logs_user_created
    ON audit_logs (user_id, created_at DESC)
    WHERE user_id IS NOT NULL;

-- History of one entity (e.g. all access events for one recording).
CREATE INDEX idx_audit_logs_org_entity
    ON audit_logs (organization_id, entity_type, entity_id, created_at DESC)
    WHERE entity_id IS NOT NULL;


-- ============================================================================
-- notifications
-- ============================================================================

-- A user's notification list (newest first) + supports recipient FK.
CREATE INDEX idx_notifications_recipient_created
    ON notifications (recipient_user_id, created_at DESC);

-- Unread notifications / unread badge count.
CREATE INDEX idx_notifications_recipient_unread
    ON notifications (recipient_user_id, created_at DESC)
    WHERE is_read = FALSE;


-- ============================================================================
-- organization_subscriptions
-- ============================================================================

-- Subscription history per organization + supports organization FK.
CREATE INDEX idx_organization_subscriptions_org_start
    ON organization_subscriptions (organization_id, start_date DESC);

-- Supports plan FK ("which organizations use this plan").
CREATE INDEX idx_organization_subscriptions_plan
    ON organization_subscriptions (plan_id);


-- ============================================================================
-- usage_logs
-- ============================================================================

-- Usage reporting per organization, type and period.
CREATE INDEX idx_usage_logs_org_type_created
    ON usage_logs (organization_id, usage_type, created_at);

-- Supports user FK.
CREATE INDEX idx_usage_logs_org_user
    ON usage_logs (organization_id, user_id)
    WHERE user_id IS NOT NULL;
