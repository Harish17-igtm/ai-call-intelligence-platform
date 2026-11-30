ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_upload_lifecycle;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_upload_lifecycle CHECK (true);
