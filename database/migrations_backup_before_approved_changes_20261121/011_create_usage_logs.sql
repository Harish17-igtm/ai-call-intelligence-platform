-- ============================================================================
-- Migration: 011_create_usage_logs.sql
-- Purpose:   Usage tracking for future subscription enforcement and reporting.
-- Database:  ai_call_intelligence
-- PostgreSQL: 18
--
-- SRS references:
--   §2.1  Super Admin monitors system usage.
--   §12   Each organization has usage statistics.
--   §13   Monthly audio minutes, storage capacity, AI analyses, reports.
--   §17   Usage_Logs entity.
--   §19   Prevent duplicate processing (see idempotency_key below).
--
-- Usage types and their required unit:
--   audio_minutes     -> minutes  (uploaded / processed audio)
--   storage_bytes     -> bytes    (positive when stored, NEGATIVE when deleted)
--   employee_count    -> count    (snapshot of active employees)
--   ai_analysis       -> count    (FUTURE: written by the Stage 2 AI worker)
--   report_generated  -> count
--
-- idempotency_key: background jobs can be retried. Writing the same key twice
-- for the same organization fails, so a retried job can never double-count.
--
-- This table is append-only for the application (privileges in 012).
-- No AI processing is implemented here.
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================

CREATE TABLE usage_logs (
    usage_log_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    organization_id VARCHAR(50) NOT NULL,

    -- NULL for system-generated usage (for example a scheduled snapshot).
    user_id BIGINT,

    usage_type VARCHAR(30) NOT NULL,

    quantity NUMERIC(20, 3) NOT NULL,

    unit VARCHAR(10) NOT NULL,

    related_entity_type VARCHAR(50),

    related_entity_id VARCHAR(100),

    idempotency_key VARCHAR(150),

    details JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_usage_logs_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations (organization_id)
        ON DELETE RESTRICT,

    -- User must belong to the SAME organization (not checked when NULL).
    CONSTRAINT fk_usage_logs_user_same_org
        FOREIGN KEY (user_id, organization_id)
        REFERENCES users (user_id, organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT chk_usage_logs_usage_type
        CHECK (usage_type IN (
            'audio_minutes', 'storage_bytes', 'employee_count',
            'ai_analysis', 'report_generated'
        )),

    CONSTRAINT chk_usage_logs_unit_matches_type
        CHECK (
            (usage_type = 'audio_minutes'    AND unit = 'minutes')
            OR (usage_type = 'storage_bytes' AND unit = 'bytes')
            OR (usage_type IN ('employee_count', 'ai_analysis', 'report_generated')
                AND unit = 'count')
        ),

    -- Only storage may be negative (space released by deletion).
    CONSTRAINT chk_usage_logs_quantity_sign
        CHECK (quantity >= 0 OR usage_type = 'storage_bytes'),

    CONSTRAINT chk_usage_logs_entity_type_not_blank
        CHECK (related_entity_type IS NULL OR LENGTH(TRIM(related_entity_type)) > 0),

    CONSTRAINT chk_usage_logs_entity_pair
        CHECK (related_entity_id IS NULL OR related_entity_type IS NOT NULL),

    CONSTRAINT chk_usage_logs_idempotency_key_not_blank
        CHECK (idempotency_key IS NULL OR LENGTH(TRIM(idempotency_key)) > 0),

    CONSTRAINT chk_usage_logs_details_is_object
        CHECK (jsonb_typeof(details) = 'object'),

    -- Retried jobs cannot record the same usage twice.
    -- (NULL keys are allowed and never conflict.)
    CONSTRAINT uq_usage_logs_org_idempotency_key
        UNIQUE (organization_id, idempotency_key)
);
