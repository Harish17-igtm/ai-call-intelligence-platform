-- ============================================================================
-- Migration: 010_create_subscriptions.sql
-- Purpose:   Subscription STRUCTURE for future SaaS commercialization.
-- Database:  ai_call_intelligence
-- PostgreSQL: 18
--
-- SRS references:
--   §2.1  Super Admin manages subscription plans and AI processing limits.
--   §12   Each organization has subscription information.
--   §13   Configurable parameters: employees, monthly audio minutes, storage
--         capacity, number of AI analyses, report access, retention period,
--         additional usage charges. Activated in the commercial SaaS phase.
--
-- NOT implemented (by design):
--   * No payment gateway, no external billing provider, no prices,
--     no "additional usage charges" rules. These are unapproved business rules.
--   * Limits are stored but NOT enforced by the database.
--
-- Two separate concepts:
--   1. subscription_plans          = platform-wide plan DEFINITIONS
--                                    (no organization_id; managed by Super Admin).
--   2. organization_subscriptions  = which plan an organization has, with
--                                    dates, status and a SNAPSHOT of the limits
--                                    at subscription time (so later plan edits
--                                    never silently change existing customers,
--                                    and per-organization adjustments are possible).
--
-- Limit convention: NULL = no limit configured (unlimited).
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1. Plan definitions (platform-level)
-- ----------------------------------------------------------------------------

CREATE TABLE subscription_plans (
    plan_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    plan_code VARCHAR(50) NOT NULL UNIQUE,

    plan_name VARCHAR(100) NOT NULL,

    description TEXT,

    status VARCHAR(20) NOT NULL DEFAULT 'active',

    -- Default limits for this plan (NULL = unlimited).
    max_employees INTEGER,

    monthly_audio_minutes INTEGER,

    storage_limit_bytes BIGINT,

    monthly_ai_analyses INTEGER,

    monthly_reports INTEGER,

    retention_days INTEGER,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT chk_subscription_plans_code_not_empty
        CHECK (LENGTH(TRIM(plan_code)) > 0),

    CONSTRAINT chk_subscription_plans_name_not_empty
        CHECK (LENGTH(TRIM(plan_name)) > 0),

    CONSTRAINT chk_subscription_plans_status
        CHECK (status IN ('active', 'retired')),

    CONSTRAINT chk_subscription_plans_limits_non_negative
        CHECK (
            (max_employees IS NULL OR max_employees >= 0)
            AND (monthly_audio_minutes IS NULL OR monthly_audio_minutes >= 0)
            AND (storage_limit_bytes IS NULL OR storage_limit_bytes >= 0)
            AND (monthly_ai_analyses IS NULL OR monthly_ai_analyses >= 0)
            AND (monthly_reports IS NULL OR monthly_reports >= 0)
        ),

    CONSTRAINT chk_subscription_plans_retention_positive
        CHECK (retention_days IS NULL OR retention_days > 0)
);


-- ----------------------------------------------------------------------------
-- 2. Organization subscriptions (tenant-level)
-- ----------------------------------------------------------------------------

CREATE TABLE organization_subscriptions (
    subscription_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    organization_id VARCHAR(50) NOT NULL,

    plan_id BIGINT NOT NULL,

    status VARCHAR(20) NOT NULL,

    start_date DATE NOT NULL,

    end_date DATE,

    renewal_date DATE,

    -- Effective limits for this organization (snapshot; NULL = unlimited).
    max_employees INTEGER,

    monthly_audio_minutes INTEGER,

    storage_limit_bytes BIGINT,

    monthly_ai_analyses INTEGER,

    monthly_reports INTEGER,

    retention_days INTEGER,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_organization_subscriptions_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations (organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_organization_subscriptions_plan
        FOREIGN KEY (plan_id)
        REFERENCES subscription_plans (plan_id)
        ON DELETE RESTRICT,

    CONSTRAINT chk_organization_subscriptions_status
        CHECK (status IN ('trial', 'active', 'suspended', 'expired', 'cancelled')),

    CONSTRAINT chk_organization_subscriptions_end_after_start
        CHECK (end_date IS NULL OR end_date >= start_date),

    CONSTRAINT chk_organization_subscriptions_renewal_after_start
        CHECK (renewal_date IS NULL OR renewal_date >= start_date),

    CONSTRAINT chk_organization_subscriptions_limits_non_negative
        CHECK (
            (max_employees IS NULL OR max_employees >= 0)
            AND (monthly_audio_minutes IS NULL OR monthly_audio_minutes >= 0)
            AND (storage_limit_bytes IS NULL OR storage_limit_bytes >= 0)
            AND (monthly_ai_analyses IS NULL OR monthly_ai_analyses >= 0)
            AND (monthly_reports IS NULL OR monthly_reports >= 0)
        ),

    CONSTRAINT chk_organization_subscriptions_retention_positive
        CHECK (retention_days IS NULL OR retention_days > 0)
);

-- At most ONE current (trial/active/suspended) subscription per organization.
-- Expired and cancelled rows remain as history.
CREATE UNIQUE INDEX uq_organization_subscriptions_one_current
    ON organization_subscriptions (organization_id)
    WHERE status IN ('trial', 'active', 'suspended');
