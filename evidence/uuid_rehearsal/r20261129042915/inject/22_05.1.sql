ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_storage_provider;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_storage_provider CHECK (true);
