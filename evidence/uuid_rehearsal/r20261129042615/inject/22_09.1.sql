ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_file_extension;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_file_extension CHECK (true);
