ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_recording_status;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_recording_status CHECK (true);
