-- ============================================================================
-- Migration: 007_create_recording_metadata.sql
-- Purpose:   Store technical audio metadata extracted from each recording
--            (for example by ffprobe during validation).
-- Database:  ai_call_intelligence
-- PostgreSQL: 18
--
-- SRS references:
--   §17  Recording_Metadata entity.
--   §3 Step 3  Audio readability / duration validation produces this data.
--
-- Design notes:
--   * One row per recording (1:1). recording_id is the primary key.
--   * Fields already in call_recordings are NOT repeated here
--     (original filename, MIME type, extension, size, duration, hash).
--   * ON DELETE CASCADE is used ONLY here: this row is pure technical detail
--     that has no meaning without its recording. Recordings themselves are
--     soft-deleted, so in normal operation no cascade happens.
--
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================

CREATE TABLE recording_metadata (
    recording_id BIGINT PRIMARY KEY,

    organization_id VARCHAR(50) NOT NULL,

    audio_codec VARCHAR(50),                      -- e.g. mp3, pcm_s16le, aac

    container_format VARCHAR(100),                -- e.g. "mp3", "wav", "mov,mp4,m4a,3gp,3g2,mj2"

    sample_rate_hz INTEGER,

    channel_count SMALLINT,

    bitrate_bps INTEGER,

    extraction_tool VARCHAR(50),                  -- e.g. "ffprobe 7.1"

    -- Any extra technical fields that vary by file type. Must be a JSON object.
    technical_details JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Recording must belong to the SAME organization.
    CONSTRAINT fk_recording_metadata_recording_same_org
        FOREIGN KEY (recording_id, organization_id)
        REFERENCES call_recordings (recording_id, organization_id)
        ON DELETE CASCADE,

    CONSTRAINT chk_recording_metadata_codec_not_blank
        CHECK (audio_codec IS NULL OR LENGTH(TRIM(audio_codec)) > 0),

    CONSTRAINT chk_recording_metadata_format_not_blank
        CHECK (container_format IS NULL OR LENGTH(TRIM(container_format)) > 0),

    CONSTRAINT chk_recording_metadata_sample_rate_positive
        CHECK (sample_rate_hz IS NULL OR sample_rate_hz > 0),

    CONSTRAINT chk_recording_metadata_channels_positive
        CHECK (channel_count IS NULL OR channel_count > 0),

    CONSTRAINT chk_recording_metadata_bitrate_positive
        CHECK (bitrate_bps IS NULL OR bitrate_bps > 0),

    CONSTRAINT chk_recording_metadata_details_is_object
        CHECK (jsonb_typeof(technical_details) = 'object')
);
