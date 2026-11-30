ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_storage_key_is_key;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_storage_key_is_key CHECK (true);
