-- ============================================================================
-- Migration: 008_create_audit_logs.sql
-- Purpose:   Append-only audit trail for organization-level and platform-level
--            activity.
-- Database:  ai_call_intelligence
-- PostgreSQL: 18
--
-- SRS references:
--   §17  Audit_Logs entity.
--   §18  Audit logs; access revocation; authorized recording playback.
--
-- Rules:
--   * organization_id is NULL ONLY for platform-level actions
--     (for example a Super Admin creating an organization).
--   * user_id is NULL ONLY for system actions (actor_type = 'system').
--   * Rows can never be updated, deleted or truncated (enforced by triggers
--     below AND by privileges granted in migration 012).
--   * NEVER log passwords, password hashes, tokens, secrets or audio content.
--     A CHECK below blocks the most obvious secret keys in `details`, but the
--     backend remains responsible for not logging sensitive data.
--
-- Foreign key note:
--   user_id uses a SIMPLE foreign key (not a same-organization composite key)
--   because a platform-level Super Admin (organization_id NULL in users) may
--   legitimately act on a specific organization.
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================

CREATE TABLE audit_logs (
    audit_log_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    organization_id VARCHAR(50),

    actor_type VARCHAR(20) NOT NULL,

    user_id BIGINT,

    action VARCHAR(100) NOT NULL,                 -- e.g. "auth.login_failed", "recording.playback_url_issued"

    entity_type VARCHAR(50),                      -- e.g. "call_recording", "user"

    entity_id VARCHAR(100),                       -- text: supports BIGINT and VARCHAR ids

    description TEXT,

    ip_address INET,

    user_agent TEXT,

    details JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_audit_logs_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations (organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_audit_logs_user
        FOREIGN KEY (user_id)
        REFERENCES users (user_id)
        ON DELETE RESTRICT,

    CONSTRAINT chk_audit_logs_actor_type
        CHECK (actor_type IN ('user', 'system')),

    CONSTRAINT chk_audit_logs_actor_consistency
        CHECK (
            (actor_type = 'user' AND user_id IS NOT NULL)
            OR (actor_type = 'system' AND user_id IS NULL)
        ),

    -- Lowercase dotted action names keep reporting consistent.
    CONSTRAINT chk_audit_logs_action_format
        CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$'),

    CONSTRAINT chk_audit_logs_entity_type_not_blank
        CHECK (entity_type IS NULL OR LENGTH(TRIM(entity_type)) > 0),

    CONSTRAINT chk_audit_logs_entity_pair
        CHECK (entity_id IS NULL OR entity_type IS NOT NULL),

    CONSTRAINT chk_audit_logs_user_agent_length
        CHECK (user_agent IS NULL OR LENGTH(user_agent) <= 1000),

    CONSTRAINT chk_audit_logs_details_is_object
        CHECK (jsonb_typeof(details) = 'object'),

    -- Partial safety net: reject obvious secret keys at the top level of details.
    CONSTRAINT chk_audit_logs_details_no_secrets
        CHECK (
            NOT (details ?| ARRAY[
                'password', 'password_hash', 'token', 'access_token',
                'refresh_token', 'secret', 'api_key', 'authorization'
            ])
        )
);


-- ----------------------------------------------------------------------------
-- Append-only protection
-- ----------------------------------------------------------------------------

CREATE FUNCTION audit_logs_prevent_modification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only: % is not allowed', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER trg_audit_logs_no_update_delete
    BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION audit_logs_prevent_modification();

CREATE TRIGGER trg_audit_logs_no_truncate
    BEFORE TRUNCATE ON audit_logs
    FOR EACH STATEMENT
    EXECUTE FUNCTION audit_logs_prevent_modification();
