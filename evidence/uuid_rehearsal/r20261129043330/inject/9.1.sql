ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_legacy_employee_same_org;
ALTER TABLE public.call_recordings DISABLE TRIGGER trg_call_recordings_sync_employee_link;
UPDATE public.call_recordings SET legacy_employee_id = 999999 WHERE storage_bucket = 'uuid-test-bucket' AND storage_key = 'uuidtest_org_a/UT-A-001/1.mp3';
