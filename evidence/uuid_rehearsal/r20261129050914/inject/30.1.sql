TRUNCATE public.employees, public.call_recordings, public.recording_metadata;
ALTER TABLE public.employees ALTER COLUMN legacy_employee_id DROP IDENTITY;
ALTER TABLE public.employees ALTER COLUMN legacy_manager_employee_id SET NOT NULL;
ALTER TABLE public.employees ALTER COLUMN legacy_manager_employee_id ADD GENERATED ALWAYS AS IDENTITY;
