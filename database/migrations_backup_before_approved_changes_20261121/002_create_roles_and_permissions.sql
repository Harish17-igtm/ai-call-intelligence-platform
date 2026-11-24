
CREATE TABLE roles (
    role_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    role_code VARCHAR(50) NOT NULL UNIQUE,

    role_name VARCHAR(100) NOT NULL,

    description TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT chk_roles_code_not_empty
        CHECK (LENGTH(TRIM(role_code)) > 0),

    CONSTRAINT chk_roles_name_not_empty
        CHECK (LENGTH(TRIM(role_name)) > 0)
);

-- 2. Permissions table
CREATE TABLE permissions (
    permission_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    permission_code VARCHAR(100) NOT NULL UNIQUE,

    permission_name VARCHAR(150) NOT NULL,

    description TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT chk_permissions_code_not_empty
        CHECK (LENGTH(TRIM(permission_code)) > 0),

    CONSTRAINT chk_permissions_name_not_empty
        CHECK (LENGTH(TRIM(permission_name)) > 0)
);

-- 3. Role-permission mapping table
CREATE TABLE role_permissions (
    role_id BIGINT NOT NULL,

    permission_id BIGINT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT pk_role_permissions
        PRIMARY KEY (role_id, permission_id),

    CONSTRAINT fk_role_permissions_role
        FOREIGN KEY (role_id)
        REFERENCES roles (role_id)
        ON DELETE CASCADE,

    CONSTRAINT fk_role_permissions_permission
        FOREIGN KEY (permission_id)
        REFERENCES permissions (permission_id)
        ON DELETE CASCADE
);

-- Index for permission lookups by role.
CREATE INDEX idx_role_permissions_permission_id
    ON role_permissions (permission_id);
