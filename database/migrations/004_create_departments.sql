
-- Migration: 004_create_departments.sql
-- Purpose: Create organization-specific departments.
-- Database: ai_call_intelligence
-- PostgreSQL: 18

CREATE TABLE departments (
    department_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    organization_id VARCHAR(50) NOT NULL,

    department_name VARCHAR(150) NOT NULL,

    description TEXT,

    status VARCHAR(20) NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_departments_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations (organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT chk_departments_name_not_empty
        CHECK (LENGTH(TRIM(department_name)) > 0),

    CONSTRAINT chk_departments_status
        CHECK (status IN ('active', 'inactive'))
);

-- Department names must be unique within each organization.
CREATE UNIQUE INDEX uq_departments_org_name
    ON departments (organization_id, LOWER(department_name));
