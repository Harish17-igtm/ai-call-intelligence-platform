ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_employee_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_legacy_employee_same_org;
ALTER TABLE public.call_recordings DISABLE TRIGGER trg_call_recordings_sync_employee_link;
UPDATE public.call_recordings r SET employee_id = e.employee_id, legacy_employee_id = e.legacy_employee_id
  FROM public.employees e WHERE e.organization_id = 'uuidtest_org_b' AND e.employee_code = 'UT-B-001' AND r.storage_bucket = 'uuid-test-bucket' AND r.storage_key = 'uuidtest_org_a/UT-A-001/1.mp3';
