
-- Migration: 003_create_users.sql
-- Purpose: Create user accounts.
-- Database: ai_call_intelligence
-- PostgreSQL: 18

CREATE TABLE users (
    user_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    organization_id VARCHAR(50),

    role_id BIGINT NOT NULL,

    full_name VARCHAR(150) NOT NULL,

    email VARCHAR(255) NOT NULL,

    password_hash VARCHAR(255) NOT NULL,

    phone VARCHAR(20),

    status VARCHAR(20) NOT NULL DEFAULT 'active',

    is_email_verified BOOLEAN NOT NULL DEFAULT FALSE,

    last_login_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_users_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations (organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_users_role
        FOREIGN KEY (role_id)
        REFERENCES roles (role_id)
        ON DELETE RESTRICT,

    CONSTRAINT chk_users_name_not_empty
        CHECK (LENGTH(TRIM(full_name)) > 0),

    CONSTRAINT chk_users_email_normalized
        CHECK (
            LENGTH(TRIM(email)) > 0
            AND email = LOWER(TRIM(email))
        ),

    CONSTRAINT chk_users_password_hash_not_empty
        CHECK (LENGTH(TRIM(password_hash)) > 0),

    CONSTRAINT chk_users_status
        CHECK (status IN ('active', 'inactive', 'suspended'))
);

-- Each organization must have unique email addresses.
CREATE UNIQUE INDEX uq_users_org_email
    ON users (organization_id, LOWER(email))
    WHERE organization_id IS NOT NULL;

-- Platform-level accounts must also have unique email addresses.
CREATE UNIQUE INDEX uq_users_platform_email
    ON users (LOWER(email))
    WHERE organization_id IS NULL;

-- Index for organization-based user lookup.
CREATE INDEX idx_users_organization_id
    ON users (organization_id);

-- Index for role-based user lookup.
CREATE INDEX idx_users_role_id
    ON users (role_id);
