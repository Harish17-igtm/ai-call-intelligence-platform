-- ============================================================================
-- Migration: 009_create_notifications.sql
-- Purpose:   In-app notifications for organization users.
-- Database:  ai_call_intelligence
-- PostgreSQL: 18
--
-- SRS references:
--   §14  Notify users about: successful uploads, failed uploads, completed AI
--        analysis, processing errors, storage limit warnings, subscription
--        usage limits. Web application first; email and WhatsApp are FUTURE
--        enhancements (not modelled here).
--   §17  Notifications entity.
--
-- Isolation:
--   * Recipient must belong to the SAME organization (composite foreign key).
--   * Migration 012 adds RLS so a user can read/update only their OWN
--     notifications inside their own organization.
--
-- Limitation: platform-level users (organization_id NULL) cannot receive
-- notifications in this table. Not required by the SRS at this stage.
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================

CREATE TABLE notifications (
    notification_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    organization_id VARCHAR(50) NOT NULL,

    recipient_user_id BIGINT NOT NULL,

    notification_type VARCHAR(50) NOT NULL,

    title VARCHAR(200) NOT NULL,

    message TEXT NOT NULL,

    is_read BOOLEAN NOT NULL DEFAULT FALSE,

    read_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_notifications_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations (organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_notifications_recipient_same_org
        FOREIGN KEY (recipient_user_id, organization_id)
        REFERENCES users (user_id, organization_id)
        ON DELETE RESTRICT,

    -- SRS §14 notification events.
    CONSTRAINT chk_notifications_type
        CHECK (notification_type IN (
            'upload_succeeded',
            'upload_failed',
            'analysis_completed',
            'processing_error',
            'storage_limit_warning',
            'subscription_usage_limit'
        )),

    CONSTRAINT chk_notifications_title_not_empty
        CHECK (LENGTH(TRIM(title)) > 0),

    CONSTRAINT chk_notifications_message_not_empty
        CHECK (LENGTH(TRIM(message)) > 0),

    CONSTRAINT chk_notifications_message_length
        CHECK (LENGTH(message) <= 2000),

    -- read_at is set exactly when the notification is read.
    CONSTRAINT chk_notifications_read_consistency
        CHECK (is_read = (read_at IS NOT NULL))
);
