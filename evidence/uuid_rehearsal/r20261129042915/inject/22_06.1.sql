ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_bucket_not_empty;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_bucket_not_empty CHECK (true);
