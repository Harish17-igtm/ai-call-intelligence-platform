
-- Organization-managed lookup tables (approved decision 4).
-- NOTE: users (user_id, organization_id) superkey uq_users_id_org is created in
-- migration 005 and is relied on by the composite foreign keys below.

CREATE TABLE call_categories (
    category_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    organization_id VARCHAR(50) NOT NULL,

    category_name VARCHAR(100) NOT NULL,

    description TEXT,

    status VARCHAR(20) NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT uq_call_categories_id_org
        UNIQUE (category_id, organization_id),

    CONSTRAINT fk_call_categories_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations (organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT chk_call_categories_name_not_empty
        CHECK (LENGTH(TRIM(category_name)) > 0),

    CONSTRAINT chk_call_categories_description_not_blank
        CHECK (description IS NULL OR LENGTH(TRIM(description)) > 0),

    CONSTRAINT chk_call_categories_status
        CHECK (status IN ('active', 'inactive'))
);

CREATE UNIQUE INDEX uq_call_categories_org_name
    ON call_categories (organization_id, LOWER(category_name));


CREATE TABLE product_services (
    product_service_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    organization_id VARCHAR(50) NOT NULL,

    product_service_name VARCHAR(150) NOT NULL,

    description TEXT,

    status VARCHAR(20) NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT uq_product_services_id_org
        UNIQUE (product_service_id, organization_id),

    CONSTRAINT fk_product_services_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations (organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT chk_product_services_name_not_empty
        CHECK (LENGTH(TRIM(product_service_name)) > 0),

    CONSTRAINT chk_product_services_description_not_blank
        CHECK (description IS NULL OR LENGTH(TRIM(description)) > 0),

    CONSTRAINT chk_product_services_status
        CHECK (status IN ('active', 'inactive'))
);

CREATE UNIQUE INDEX uq_product_services_org_name
    ON product_services (organization_id, LOWER(product_service_name));

CREATE TABLE call_recordings (
    recording_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    organization_id VARCHAR(50) NOT NULL,

    -- SRS §4.2: every recording has an Employee ID.
    employee_id BIGINT NOT NULL,

    uploaded_by_user_id BIGINT NOT NULL,

    -- ---------- Upload details entered by the user (SRS §3 Step 2) ----------
    original_filename VARCHAR(255) NOT NULL,

    recording_date DATE NOT NULL,                 -- SRS "Call date"

    customer_reference VARCHAR(150),              -- optional name / reference ID

    category_id BIGINT NOT NULL,

    product_service_id BIGINT NOT NULL,

    call_outcome VARCHAR(100),                    -- optional, as entered by the user

    description TEXT,                             -- user-entered description

    -- ---------- Consent (SRS §3 Step 3, §18) ----------
    consent_declared_at TIMESTAMPTZ NOT NULL,

    consent_version VARCHAR(20) NOT NULL,         -- which consent wording was accepted

    -- ---------- Private object storage reference ----------
    storage_provider VARCHAR(20) NOT NULL,

    storage_bucket VARCHAR(63) NOT NULL,          -- S3 bucket names are max 63 chars

    storage_key VARCHAR(1024) NOT NULL,           -- S3 object keys are max 1024 bytes

    -- ---------- File facts ----------
    mime_type VARCHAR(100) NOT NULL,

    file_extension VARCHAR(10) NOT NULL,

    file_size_bytes BIGINT,                       -- known once upload completes

    file_sha256 CHAR(64),                         -- duplicate detection

    duration_seconds NUMERIC(10, 3),              -- known after audio validation

    -- ---------- Lifecycle ----------
    upload_status VARCHAR(20) NOT NULL DEFAULT 'uploading',

    upload_failure_reason TEXT,

    uploaded_at TIMESTAMPTZ,                      -- SRS "Upload timestamp"

    -- NULL until the upload completes; then follows the SRS §4.2 statuses.
    recording_status VARCHAR(20),

    status_reason TEXT,                           -- e.g. why validation failed

    -- ---------- Retention and soft deletion ----------
    retention_expires_at TIMESTAMPTZ,

    deleted_at TIMESTAMPTZ,

    deleted_by_user_id BIGINT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- ======================= Keys =======================

    -- Superkey for composite foreign keys from child tables
    -- (recording_metadata now; Stage 2 AI tables later).
    CONSTRAINT uq_call_recordings_id_org
        UNIQUE (recording_id, organization_id),

    -- An object in storage belongs to exactly one recording.
    CONSTRAINT uq_call_recordings_storage_object
        UNIQUE (storage_bucket, storage_key),

    CONSTRAINT fk_call_recordings_organization
        FOREIGN KEY (organization_id)
        REFERENCES organizations (organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_call_recordings_employee_same_org
        FOREIGN KEY (employee_id, organization_id)
        REFERENCES employees (employee_id, organization_id)
        ON DELETE RESTRICT,
    CONSTRAINT fk_call_recordings_category_same_org
        FOREIGN KEY (category_id, organization_id)
        REFERENCES call_categories (category_id, organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_call_recordings_product_service_same_org
        FOREIGN KEY (product_service_id, organization_id)
        REFERENCES product_services (product_service_id, organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_call_recordings_uploader_same_org
        FOREIGN KEY (uploaded_by_user_id, organization_id)
        REFERENCES users (user_id, organization_id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_call_recordings_deleted_by_same_org
        FOREIGN KEY (deleted_by_user_id, organization_id)
        REFERENCES users (user_id, organization_id)
        ON DELETE RESTRICT,

    -- ======================= Checks =======================

    CONSTRAINT chk_call_recordings_filename_not_empty
        CHECK (LENGTH(TRIM(original_filename)) > 0),



    CONSTRAINT chk_call_recordings_customer_ref_not_blank
        CHECK (customer_reference IS NULL OR LENGTH(TRIM(customer_reference)) > 0),

    CONSTRAINT chk_call_recordings_outcome_not_blank
        CHECK (call_outcome IS NULL OR LENGTH(TRIM(call_outcome)) > 0),

    CONSTRAINT chk_call_recordings_consent_version_not_empty
        CHECK (LENGTH(TRIM(consent_version)) > 0),

    CONSTRAINT chk_call_recordings_storage_provider
        CHECK (storage_provider IN ('rustfs', 'aws_s3')),

    CONSTRAINT chk_call_recordings_bucket_not_empty
        CHECK (LENGTH(TRIM(storage_bucket)) > 0),

    -- Must be an object KEY, never a URL (no "http://", "https://", "s3://" ...).
    CONSTRAINT chk_call_recordings_storage_key_is_key
        CHECK (
            LENGTH(TRIM(storage_key)) > 0
            AND storage_key !~* '^[a-z][a-z0-9+.-]*://'
        ),

    CONSTRAINT chk_call_recordings_mime_type_audio
        CHECK (mime_type ~ '^audio/[a-z0-9.+-]+$'),

    -- SRS §3 Step 2 supported formats.
    CONSTRAINT chk_call_recordings_file_extension
        CHECK (file_extension IN ('mp3', 'wav', 'm4a', 'aac')),

    CONSTRAINT chk_call_recordings_file_size_positive
        CHECK (file_size_bytes IS NULL OR file_size_bytes > 0),

    CONSTRAINT chk_call_recordings_sha256_format
        CHECK (file_sha256 IS NULL OR file_sha256 ~ '^[0-9a-f]{64}$'),

    CONSTRAINT chk_call_recordings_duration_positive
        CHECK (duration_seconds IS NULL OR duration_seconds > 0),

    CONSTRAINT chk_call_recordings_upload_status
        CHECK (upload_status IN ('uploading', 'uploaded', 'failed')),

    -- SRS §4.2 processing statuses.
    CONSTRAINT chk_call_recordings_recording_status
        CHECK (
            recording_status IS NULL
            OR recording_status IN (
                'uploaded', 'validating', 'queued', 'transcribing',
                'analysing', 'completed', 'failed'
            )
        ),

    -- A completed upload has its size, hash, timestamp and a processing status.
    -- An incomplete or failed upload has no processing status yet.
    CONSTRAINT chk_call_recordings_upload_lifecycle
        CHECK (
            (
                upload_status = 'uploaded'
                AND uploaded_at IS NOT NULL
                AND file_size_bytes IS NOT NULL
                AND file_sha256 IS NOT NULL
                AND recording_status IS NOT NULL
            )
            OR (
                upload_status <> 'uploaded'
                AND recording_status IS NULL
            )
        ),

    CONSTRAINT chk_call_recordings_upload_failure_reason
        CHECK (upload_status = 'failed' OR upload_failure_reason IS NULL),

    -- Soft-delete fields are set together.
    CONSTRAINT chk_call_recordings_soft_delete
        CHECK ((deleted_at IS NULL) = (deleted_by_user_id IS NULL))
);

