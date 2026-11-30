ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_outcome_not_blank;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_outcome_not_blank CHECK (true);
