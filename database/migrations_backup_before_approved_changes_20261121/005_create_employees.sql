-- ============================================================================
-- Migration: 005_create_employees.sql
-- Purpose:   1) Add tenant "superkey" UNIQUE constraints to departments and users
--               so new tables can use composite (id, organization_id) foreign
--               keys that make cross-organization links impossible.
--            2) Create the employees table.
-- Database:  ai_call_intelligence
-- PostgreSQL: 18
--
-- SRS references:
--   §2.2  Company Admin: add/manage employees, assign managers.
--   §2.3  Manager: view assigned team members.
--   §12   Each organization has employee accounts and a department structure;
--         company information must be isolated.
--   §17   Employees entity; all organization-owned records carry an
--         organization identifier.
--
-- Changes to EXISTING tables (approved 2026-11-21):
--   ALTER TABLE departments ADD CONSTRAINT uq_departments_id_org
--   ALTER TABLE users       ADD CONSTRAINT uq_users_id_org
--   Both are add-only. department_id and user_id are already primary keys,
--   so these constraints can never fail on existing rows. Nothing is dropped.
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1. Tenant superkeys on existing tables (targets for composite foreign keys)
-- ----------------------------------------------------------------------------

ALTER TABLE departments
    ADD CONSTRAINT uq_departments_id_org
    UNIQUE (department_id, organization_id);

-- users.organization_id is NULL for platform-level accounts (Super Admin).
-- Composite foreign keys from tenant tables can therefore only ever point to
-- users who belong to the SAME organization, never to platform accounts.
ALTER TABLE users
    ADD CONSTRAINT uq_users_id_org
    UNIQUE (user_id, organization_id);


-- ----------------------------------------------------------------------------
-- 2. Employees
-- ----------------------------------------------------------------------------

CREATE TABLE employees (
    employee_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    organization_id VARCHAR(50) NOT NULL,

    -- Optional: an employee may not be assigned to a department yet.
    department_id BIGINT,

    -- Optional: an employee may exist without a login account.
    user_id BIGINT,

    -- Optional: reporting manager / team leader (SRS §2.2 "Assign managers").
    manager_employee_id BIGINT,

    employee_code VARCHAR(50) NOT NULL,

    full_name VARCHAR(150) NOT NULL,

    designation VARCHAR(100),

    employment_status VARCHAR(20) NOT NULL DEFAULT 'active',

    joining_date DATE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Superkey so other tables (and the manager self-reference) can use
    -- composite foreign keys that enforce the same organization.
    CONSTRAINT uq_employees_id_org
        UNIQUE (employee_id, organization_id),

    -- One employee profile per login account.
    CONSTRAINT uq_employees_user_id
        UNIQUE (user_id),

    CONSTRAINT fk_employees_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations (organization_id)
        ON DELETE RESTRICT,

    -- Department must belong to the SAME organization.
    -- (MATCH SIMPLE: not checked when department_id is NULL.)
    CONSTRAINT fk_employees_department_same_org
        FOREIGN KEY (department_id, organization_id)
        REFERENCES departments (department_id, organization_id)
        ON DELETE RESTRICT,

    -- Login account must belong to the SAME organization.
    -- (MATCH SIMPLE: not checked when user_id is NULL.)
    CONSTRAINT fk_employees_user_same_org
        FOREIGN KEY (user_id, organization_id)
        REFERENCES users (user_id, organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT chk_employees_code_not_empty
        CHECK (LENGTH(TRIM(employee_code)) > 0),

    CONSTRAINT chk_employees_name_not_empty
        CHECK (LENGTH(TRIM(full_name)) > 0),

    CONSTRAINT chk_employees_designation_not_blank
        CHECK (designation IS NULL OR LENGTH(TRIM(designation)) > 0),

    CONSTRAINT chk_employees_status
        CHECK (employment_status IN ('active', 'inactive')),

    CONSTRAINT chk_employees_not_own_manager
        CHECK (manager_employee_id IS NULL OR manager_employee_id <> employee_id)
);

-- Manager must be an employee of the SAME organization.
-- Added after CREATE TABLE because it references this table's own superkey.
ALTER TABLE employees
    ADD CONSTRAINT fk_employees_manager_same_org
    FOREIGN KEY (manager_employee_id, organization_id)
    REFERENCES employees (employee_id, organization_id)
    ON DELETE RESTRICT;

-- Employee codes are unique within an organization (case-insensitive).
-- This also serves organization-based employee lookups.
CREATE UNIQUE INDEX uq_employees_org_code
    ON employees (organization_id, LOWER(employee_code));
