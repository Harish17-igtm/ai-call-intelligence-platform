ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_organization;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_employee_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_legacy_employee_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_category_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_product_service_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_uploader_same_org;
UPDATE public.call_recordings SET organization_id = 'uuidtest_org_ghost' WHERE storage_bucket = 'uuid-test-bucket' AND storage_key = 'uuidtest_org_a/UT-A-001/1.mp3';
