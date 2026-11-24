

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

-- Supports lookup FK (category_id, organization_id) and category filtering (SRS §10).
CREATE INDEX idx_call_recordings_org_category
    ON call_recordings (organization_id, category_id);

-- Supports lookup FK (product_service_id, organization_id) and product filtering (SRS §10).
CREATE INDEX idx_call_recordings_org_product_service
    ON call_recordings (organization_id, product_service_id);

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


-- ============================================================================
-- Automatic updated_at (approved decision 7)
--
-- One reusable trigger function, attached BEFORE UPDATE to every table that has
-- an updated_at column (11 tables). permissions, role_permissions, audit_logs,
-- notifications and usage_logs have no updated_at column and get no trigger.
--
-- The WHEN clause skips no-op updates (row unchanged), so updated_at only moves
-- when data actually changes. CURRENT_TIMESTAMP is the transaction start time,
-- consistent with the column defaults.
-- ============================================================================

CREATE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_organizations_set_updated_at
    BEFORE UPDATE ON organizations
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_roles_set_updated_at
    BEFORE UPDATE ON roles
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_users_set_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_departments_set_updated_at
    BEFORE UPDATE ON departments
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_employees_set_updated_at
    BEFORE UPDATE ON employees
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_call_categories_set_updated_at
    BEFORE UPDATE ON call_categories
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_product_services_set_updated_at
    BEFORE UPDATE ON product_services
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_call_recordings_set_updated_at
    BEFORE UPDATE ON call_recordings
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_recording_metadata_set_updated_at
    BEFORE UPDATE ON recording_metadata
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_subscription_plans_set_updated_at
    BEFORE UPDATE ON subscription_plans
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_organization_subscriptions_set_updated_at
    BEFORE UPDATE ON organization_subscriptions
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
    EXECUTE FUNCTION set_updated_at();
