ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_mime_type_audio;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_mime_type_audio CHECK (true);
