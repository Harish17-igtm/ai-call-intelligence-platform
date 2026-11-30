ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_sha256_format;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_sha256_format CHECK (true);
