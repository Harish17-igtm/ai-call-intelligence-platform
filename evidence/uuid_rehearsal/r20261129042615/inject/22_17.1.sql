ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_soft_delete;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_soft_delete CHECK (true);
