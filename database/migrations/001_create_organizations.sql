

CREATE TABLE organizations (
    organization_id VARCHAR(50) PRIMARY KEY,

    company_name VARCHAR(150) NOT NULL,

    organization_code VARCHAR(50) NOT NULL UNIQUE,

    contact_person VARCHAR(150),

    phone VARCHAR(20),

    email VARCHAR(255),

    status VARCHAR(20) NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT chk_organizations_id_not_empty
        CHECK (LENGTH(TRIM(organization_id)) > 0),

    CONSTRAINT chk_organizations_name_not_empty
        CHECK (LENGTH(TRIM(company_name)) > 0),

    CONSTRAINT chk_organizations_code_not_empty
        CHECK (LENGTH(TRIM(organization_code)) > 0),

    CONSTRAINT chk_organizations_status
        CHECK (status IN ('active', 'inactive', 'suspended'))
);

-- Index for organization name searches.
CREATE INDEX idx_organizations_company_name
    ON organizations (company_name);

-- Index for organization status filtering.
CREATE INDEX idx_organizations_status
    ON organizations (status);