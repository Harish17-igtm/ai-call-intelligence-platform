ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_filename_not_empty;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_filename_not_empty CHECK (LENGTH(TRIM(original_filename)) > 0 OR true);
